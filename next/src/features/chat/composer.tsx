import { ArrowUp, ChevronDown, FileText, Paperclip, Square, X } from "lucide";
import { createSignal, For, Loading, Show, untrack } from "solid-js";
import type { ChatConversation } from "studio-web/types";

import { api } from "../../api/client";
import { thumbUrl } from "../../api/media";
import { desktop } from "../../lib/viewport";
import { createChat, sendMessage, useChatModels, useRenameChat, useStop } from "../../queries/chat";
import { queryClient } from "../../queries/client";
import { keys } from "../../queries/keys";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { TextArea } from "../../ui/text-field";
import { chatPrefs, saveChatPrefs, saveDraft, setCurrent } from "./current";
import { handover, setHandover } from "./links";
import { Mentions } from "./mentions";

type Attachment = { key: number; name: string; url?: string; id?: number; text?: string };
export type Failure = { message: string; retry: () => void };
let keySeq = 0;
const touch = matchMedia("(pointer: coarse)");

/** The message box: grows in place above the keyboard; Send becomes Stop while the model replies. */
export function Composer(props: {
  id: string;
  conversation?: ChatConversation;
  onFailure: (f?: Failure) => void;
}) {
  const models = useChatModels();
  const stop = useStop();
  const rename = useRenameChat();
  const fresh = () => props.id === "new";
  // Text stays local so typing never re-renders the thread; each chat keeps its draft.
  const [text, setText] = createSignal(
    () => (fresh() && handover()?.text) || untrack(() => chatPrefs.drafts[props.id]) || "",
  );
  const [attachments, setAttachments] = createSignal<Attachment[]>(() =>
    fresh()
      ? (handover()?.images ?? []).map((id) => ({
          key: keySeq++,
          name: "Image",
          id,
          url: thumbUrl({ id }),
        }))
      : [],
  );
  const [mention, setMention] = createSignal<string>();
  let box!: HTMLTextAreaElement,
    picker!: HTMLInputElement,
    timer = 0;
  const replying = () => props.conversation?.status === "replying";
  const model = () =>
    (fresh() ? chatPrefs.model : props.conversation?.model) ||
    (models.data.find((m) => m.ready && m.backend === "radiance")?.id ?? "");
  const uploading = () => attachments().some((a) => a.url && !a.id && a.text === undefined);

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
  const attach = (files: FileList | File[]) => {
    for (const file of files) {
      const a: Attachment = { key: keySeq++, name: file.name };
      if (file.type.startsWith("image/")) {
        a.url = URL.createObjectURL(file);
        const form = new FormData();
        form.append("files", file);
        void api
          .request("POST /api/media/import", { body: form })
          .then((r) =>
            setAttachments((l) =>
              l.map((x) => (x.key === a.key ? { ...x, id: r?.[0]?.media?.id } : x)),
            ),
          );
      } else
        void file
          .text()
          .then((t) =>
            setAttachments((l) => l.map((x) => (x.key === a.key ? { ...x, text: t } : x))),
          );
      setAttachments((l) => [...l, a]);
    }
  };
  const pickModel = (id: string) => {
    saveChatPrefs({ model: id });
    if (props.conversation) rename.mutate({ ...props.conversation, model: id });
  };

  const send = async () => {
    const content = text().trim(),
      items = attachments();
    if ((!content && !items.length) || uploading() || replying()) return;
    const body =
      content +
      items
        .filter((a) => a.text !== undefined)
        .map((a) => `\n\n\`\`\`${a.name}\n${a.text}\n\`\`\``)
        .join("");
    setText("");
    setAttachments([]);
    saveDraft(props.id, "");
    setHandover(undefined);
    props.onFailure(undefined);
    let id = props.id;
    try {
      if (fresh()) {
        const c = await createChat(model());
        queryClient.setQueryData(keys.chat(c.id), { conversation: c, messages: [], nextAfter: 0 });
        setCurrent((id = c.id));
      }
      await sendMessage(id, {
        content: body,
        images: items.flatMap((a) => (a.id ? [a.id] : [])),
        model: model(),
      });
    } catch (e) {
      // A failed send puts the text and attachments back.
      setText(content);
      setAttachments(items);
      saveDraft(id, content);
      props.onFailure({ message: (e as Error).message, retry: () => void send() });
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
      void send();
    }
  };

  return (
    <form
      class="relative shrink-0 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:pb-4"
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
      <div class="rounded-xl border border-border bg-surface p-1.5 focus-within:border-foreground/30">
        <Show when={attachments().length}>
          <div class="flex flex-wrap gap-1.5 p-1">
            <For each={attachments()}>
              {(a) => (
                <span class="flex h-11 items-center gap-2 rounded-md bg-default pr-1 pl-1 text-xs">
                  <Show when={a.url} fallback={<Icon of={FileText} class="ml-1 size-4" />}>
                    <img src={a.url} alt="" class="size-9 rounded-sm object-cover" />
                  </Show>
                  <span class="max-w-32 truncate">{a.name}</span>
                  <Show when={a.url && !a.id}>
                    <Spinner />
                  </Show>
                  <Button
                    variant="ghost"
                    size="sm"
                    label={`Remove ${a.name}`}
                    onClick={() => setAttachments((l) => l.filter((x) => x.key !== a.key))}
                  >
                    <Icon of={X} />
                  </Button>
                </span>
              )}
            </For>
          </div>
        </Show>
        <TextArea
          ref={(el) => (box = el)}
          label="Message"
          value={text()}
          onChange={type}
          onKeyDown={keyDown}
          rows={1}
          placeholder="Message Studio"
          enterkeyhint={desktop() ? "send" : "enter"}
          class="max-h-48 min-h-11 border-0! bg-transparent! px-2.5 text-base shadow-none! focus:ring-0! md:min-h-9 md:text-sm"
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
                  isDisabled={replying()}
                  class="max-w-48 gap-1 text-muted"
                >
                  <span class="truncate">
                    {models.data.find((m) => m.id === model())?.name ?? "Model"}
                  </span>
                  <Icon of={ChevronDown} class="size-3.5" />
                </Button>
              )}
              items={models.data.map((m, i) => ({
                label: m.name,
                checked: m.id === model(),
                hint: m.ready ? undefined : "Loading",
                onSelect: () => pickModel(m.id),
                section:
                  i === models.data.findIndex((x) => x.backend === m.backend)
                    ? m.backend === "cloud"
                      ? "Cloud"
                      : "Local"
                    : undefined,
                icon: (
                  <span
                    class={["size-2 rounded-full", m.ready ? "bg-success" : "border border-muted"]}
                  />
                ),
              }))}
            />
          </Loading>
          <span class="flex-1" />
          <Show
            when={replying()}
            fallback={
              <Button
                type="submit"
                label="Send"
                class="rounded-full"
                isDisabled={(!text().trim() && !attachments().length) || uploading()}
                onPointerDown={(e: PointerEvent) => e.preventDefault()}
              >
                <Icon of={ArrowUp} />
              </Button>
            }
          >
            <Button
              label="Stop"
              class="rounded-full"
              onClick={() => props.conversation && stop.mutate(props.conversation.id)}
            >
              <Icon of={Square} class="fill-current" />
            </Button>
          </Show>
        </div>
      </div>
    </form>
  );
}
