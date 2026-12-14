import { useNavigate } from "@solidjs/router";
import { ArrowUp, Paperclip, Square } from "lucide";
import { createSignal, Loading, Show, untrack } from "solid-js";

import type { ChatConversation } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import {
  chatKey,
  createChat,
  sendMessage,
  titleFrom,
  useRenameChat,
  useStop,
} from "../../queries/chat";
import { queryClient } from "../../queries/client";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { TextArea } from "../../ui/text-field";
import { Attachments, useAttachments } from "./attachments";
import { chatPrefs, saveChatPrefs, saveDraft } from "./current";
import { GenerationChip, useGenerationModels } from "./generation";
import { handover, setHandover } from "./links";
import { Mentions } from "./mentions";
import { useChatModel } from "./model";

export type Failure = { message: string; retry: () => void };
const touch = matchMedia("(pointer: coarse)");

/**
 * The message box: grows in place above the keyboard. While the model replies, Stop joins Send,
 * whose messages wait for the reply to end, and Alt+Enter steers the reply instead.
 */
export function Composer(props: {
  id: string;
  conversation?: ChatConversation;
  onFailure: (f?: Failure) => void;
  onSend: () => void;
}) {
  const { models, model } = useChatModel(() => props.conversation);
  const { routing } = useGenerationModels();
  const stop = useStop();
  const navigate = useNavigate();
  const rename = useRenameChat();
  const fresh = () => props.id === "new";
  // Text stays local so typing never re-renders the thread; each chat keeps its draft.
  const [text, setText] = createSignal(
    () => (fresh() && handover()?.text) || untrack(() => chatPrefs.drafts[props.id]) || "",
  );
  const { attachments, setAttachments, attach, uploading } = useAttachments(() =>
    fresh() ? (handover()?.images ?? []) : [],
  );
  const [mention, setMention] = createSignal<string>();
  let box!: HTMLTextAreaElement,
    picker!: HTMLInputElement,
    timer = 0;
  const replying = () => props.conversation?.status === "running";

  const type = (v: string) => {
    setText(v);
    setMention(/(?:^|\s)@([\w-]*)$/.exec(v.slice(0, box.selectionStart))?.[1]);
    clearTimeout(timer);
    const id = props.id;
    timer = window.setTimeout(() => saveDraft(id, v), 500);
  };
  const mentionPick = (name: string) => {
    const at = box.selectionStart,
      before = text()
        .slice(0, at)
        .replace(/@[\w-]*$/, `@${name} `);
    type(before + text().slice(at));
    setMention(undefined);
    box.focus();
  };
  const pickModel = (id: string) => {
    saveChatPrefs({ model: id });
    if (props.conversation) rename.mutate({ ...props.conversation, model: id });
  };

  const send = async (steer = false) => {
    const content = text().trim(),
      items = attachments();
    if ((!content && !items.length) || !model() || uploading()) return;
    const body =
      content +
      items
        .filter((a) => a.text !== undefined)
        .map((a) => `\n\n\`\`\`${a.name}\n${a.text}\n\`\`\``)
        .join("");
    clearTimeout(timer);
    setText("");
    setAttachments([]);
    saveDraft(props.id, "");
    setHandover(undefined);
    saveChatPrefs({ model: model() });
    props.onFailure(undefined);
    props.onSend();
    let id = props.id;
    try {
      if (fresh()) {
        const c = await createChat(model(), titleFrom(content));
        queryClient.setQueryData(
          chatKey(c.id),
          (old: object | undefined) => old ?? { conversation: c, messages: [], nextAfter: 0 },
        );
        id = c.id;
        navigate(`/chat/${id}`, { replace: true, scroll: false });
      }
      await sendMessage(id, {
        content: body,
        images: items.flatMap((a) => (a.id ? [a.id] : [])),
        model: model(),
        steer: steer || undefined,
        ...routing(),
      });
    } catch (e) {
      // A failed send puts the text and attachments back.
      setText(content);
      setAttachments(items);
      saveDraft(id, content);
      props.onFailure({ message: (e as Error).message, retry: () => void send(steer) });
    }
  };
  const keyDown = (e: KeyboardEvent) => {
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.isComposing &&
      !touch.matches &&
      mention() === undefined
    ) {
      e.preventDefault();
      void send(e.altKey && replying());
    }
  };

  return (
    <form
      class="relative shrink-0 pt-1 pb-(--safe-bottom) md:pb-4"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onPaste={(e) => {
        if (e.clipboardData?.files.length) {
          e.preventDefault();
          attach(e.clipboardData.files);
        }
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer?.files.length) attach(e.dataTransfer.files);
      }}
    >
      <Show when={mention() !== undefined}>
        <Loading fallback={null}>
          <Mentions query={mention()!} onPick={mentionPick} onClose={() => setMention(undefined)} />
        </Loading>
      </Show>
      <div class="border border-border bg-surface nest [--nest-radius:var(--radius-xl)] [--nest-inset:--spacing(1.5)] p-(--nest-inset) focus-within:border-foreground/30">
        <Attachments
          items={attachments()}
          onRemove={(key) => setAttachments((l) => l.filter((x) => x.key !== key))}
        />
        <TextArea
          ref={(el) => (box = el)}
          label="Message"
          value={text()}
          onChange={type}
          onKeyDown={keyDown}
          rows={1}
          placeholder="Message Studio"
          enterkeyhint={desktop() ? "send" : "enter"}
          class="max-h-48 min-h-9 border-0! bg-transparent! px-2.5 text-sm shadow-none! focus:ring-0! pointer-coarse:min-h-11 pointer-coarse:text-base"
        />
        <div class="flex items-center gap-1">
          <input
            ref={picker}
            type="file"
            multiple
            accept="image/*,text/*,.md,.json,.csv"
            class="hidden"
            onChange={(e) => {
              if (e.currentTarget.files) attach(e.currentTarget.files);
              e.currentTarget.value = "";
            }}
          />
          <Button variant="ghost" label="Attach Files" onClick={() => picker.click()}>
            <Icon of={Paperclip} />
          </Button>
          <Loading fallback={null}>
            <Menu
              placement="top-start"
              label="Model"
              trigger={(t) => (
                <Button
                  {...t}
                  variant="ghost"
                  size="sm"
                  menu
                  disabled={replying()}
                  class="min-w-0 gap-1 text-muted"
                >
                  <span class="truncate">
                    {models.data.find((m) => m.id === model())?.name ?? "Model"}
                  </span>
                </Button>
              )}
              items={models.data.map((m, i) => ({
                label: m.name,
                checked: m.id === model(),
                onSelect: () => pickModel(m.id),
                section:
                  i === models.data.findIndex((x) => x.cloud === m.cloud)
                    ? m.cloud
                      ? "Cloud"
                      : "Local"
                    : undefined,
              }))}
            />
          </Loading>
          <Loading fallback={null}>
            <GenerationChip />
          </Loading>
          <span class="flex-1" />
          <Show when={replying()}>
            <Button
              variant="secondary"
              label="Stop"
              class="rounded-full!"
              onClick={() => props.conversation && stop.mutate(props.conversation.id)}
            >
              <Icon of={Square} class="fill-current" />
            </Button>
          </Show>
          <Button
            type="submit"
            label="Send"
            class="rounded-full!"
            disabled={(!text().trim() && !attachments().length) || !model() || uploading()}
            onPointerDown={(e: PointerEvent) => e.preventDefault()}
          >
            <Icon of={ArrowUp} />
          </Button>
        </div>
      </div>
    </form>
  );
}
