import { ArrowUp, Square } from "lucide";
import { createEffect, For, Loading, Show } from "solid-js";

import type { ChatConversation } from "../../../api/types.gen";
import { handover } from "../../../app/openers/handover";
import { desktop, touchOnly } from "../../../lib/screen/viewport";
import { usePreferences } from "../../../queries/account/settings";
import { Button } from "../../../ui/buttons/button";
import { TextArea } from "../../../ui/fields/text-field";
import { focus } from "../../../ui/layers/overlay";
import { Icon } from "../../../ui/marks/icon";
import { Fold, useFolding } from "../../../ui/rows/fold";
import { CharactersChip } from "../../composer/characters/character-chip";
import { askEdit, draftPicked, pickDraft } from "../conversation/asked";
import { useStop } from "../conversation/messages";
import { messagesOf, useChat } from "../conversation/queries";
import { nearlyFull, useCarryOn } from "../setup/carry-on";
import { ChatModelChip } from "../setup/model-chip";
import { ChatSettingsChip } from "../setup/settings-chip";
import { useSetup } from "../setup/setup";
import { correctSummary, summaryOf } from "../setup/summary";
import { ToolsChip } from "../setup/tools-chip";
import { useAttachments } from "../unsent/attachments";
import { useTyping } from "../unsent/typing";
import { AttachChip } from "./attach";
import { Attachments } from "./attachments";
import { type Failure, useSubmit } from "./submit";

/**
 * The message box: grows in place above the keyboard. While the model replies, Stop joins Send,
 * whose messages wait for the reply to end, and Alt+Enter steers the reply instead.
 */
export function Composer(props: {
  id: string;
  conversation?: ChatConversation;
  /** Why models are missing, where some are. */
  noModels?: string;
  onFailure: (f?: Failure) => void;
  onSend: () => void;
}) {
  const fresh = () => props.id === "new";
  const chat = useSetup(() => props.conversation, fresh);
  const conversation = () => props.conversation;
  const stop = useStop();
  const thread = useChat(() => props.id);
  const summary = () => summaryOf(thread.isSuccess ? thread.data : undefined);
  const prefs = usePreferences();
  const typing = useTyping(
    () => props.id,
    () => (fresh() ? prefs.data?.chatDraft : props.conversation?.unsent),
    () => fresh() && handover()?.text,
  );
  const attached = useAttachments(
    () => props.id,
    () => (fresh() && handover()) || undefined,
    chat.readsImages,
    chat.readsDocuments,
  );
  const { adder, attach, setAttachments } = attached;
  const { text } = typing;
  const type = (v: string) => {
    attached.keep();
    typing.type(v);
  };
  /** Why nothing can be sent for want of a model. */
  const noModel = () =>
    chat.model()
      ? undefined
      : chat.known().length
        ? "Choose a model to send this."
        : (props.noModels ?? "Loading Models");
  const { moved, readable, send, sendable } = useSubmit(props, typing, attached, chat, noModel);
  const shown = useFolding(() => !!readable().length && readable());
  const replying = () => props.conversation?.status === "running";
  const offering = () => !replying() && !text() && !!props.conversation?.next?.length;
  const next = useFolding(() => offering() && props.conversation?.next);

  const carryOn = useCarryOn();
  const full = () => nearlyFull(props.conversation) && !replying() && !text();

  // With a mouse, the box takes focus as a chat or a new chat opens; flush any pending draft for the previous chat.
  let box: HTMLTextAreaElement | undefined;
  let lastPicked = "";
  createEffect(
    () => props.id,
    (id) => {
      typing.flush();
      lastPicked = "";
      moved(id);
      if (!touchOnly) focus(box);
    },
  );
  // Tapping an assistant choice pill fills the input box without submitting so the message can be edited.
  createEffect(draftPicked, (picked) => {
    if (!picked || picked.chat !== props.id) return;
    // Taken once, or it would come back after it was sent as the chat is opened again.
    pickDraft(undefined);
    const current = text();
    const next =
      !current.trim() || current === lastPicked
        ? picked.text
        : `${current.trimEnd()} ${picked.text}`;
    lastPicked = next;
    type(next);
    requestAnimationFrame(() => {
      if (!box) return;
      focus(box);
      box.setSelectionRange(next.length, next.length);
    });
  });
  const keyDown = (e: KeyboardEvent) => {
    // From an empty box, Escape stops the reply and ↑ edits the last message sent.
    if (!text() && !e.isComposing && props.conversation) {
      const last = messagesOf(props.id).findLast((m) => m.role === "user" && !m.queue);
      if (e.key === "Escape" && replying()) {
        e.preventDefault();
        stop.mutate(props.conversation.id);
      } else if (e.key === "ArrowUp" && !replying() && last) {
        e.preventDefault();
        askEdit(last.id);
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !touchOnly) {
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
      {/* Short next messages under the newest reply, while the box is empty; a tap fills the box. */}
      <Fold open={offering()}>
        <div class="flex gap-1.5 overflow-x-auto pb-2 [scrollbar-width:none]">
          <For each={next() ?? []} keyed={false}>
            {(line) => (
              <Button
                size="sm"
                variant="secondary"
                class="shrink-0"
                onClick={() => {
                  const picked = line();
                  type(picked);
                  requestAnimationFrame(() => {
                    if (!box) return;
                    focus(box);
                    box.setSelectionRange(picked.length, picked.length);
                  });
                }}
              >
                {line()}
              </Button>
            )}
          </For>
        </div>
      </Fold>
      {/* One tap to go on once the model can barely hold the chat, while nothing is being written. */}
      <Fold open={full()}>
        <div class="flex pb-2">
          <Button
            size="sm"
            variant="secondary"
            pending={carryOn.pending(props.id)}
            title="Opens New Chat with a summary of this one and its settings."
            onClick={() => props.conversation && carryOn.run(props.conversation)}
          >
            Continue in New Chat
          </Button>
        </div>
      </Fold>
      <div
        data-popup-anchor
        class="relative border border-border bg-surface nest [--nest-radius:var(--radius-xl)] [--nest-inset:--spacing(1.5)] p-(--nest-inset) focus-within:border-foreground/30"
      >
        <Fold open={!!readable().length}>
          <Attachments
            items={shown() ?? []}
            onRemove={(key) => setAttachments((l) => l.filter((x) => x.key !== key))}
          />
        </Fold>
        <div class="flex flex-col gap-1">
          <div
            class="min-w-0"
            // Typing that leaves the text as it was, as pasting over it does, changes nothing for the
            // box to report, yet makes it this browser's.
            onInput={(e) => {
              if (!typing.typedHere()) type((e.target as HTMLTextAreaElement).value);
            }}
          >
            <TextArea
              hideLabel
              label="Message"
              value={text()}
              onChange={type}
              onKeyDown={keyDown}
              ref={(el) => (box = el)}
              rows={1}
              placeholder={(fresh() && handover()?.placeholder) || "Message Studio"}
              enterkeyhint={desktop() ? "send" : "enter"}
              bare
              class="max-h-48 min-h-9 px-2.5 text-sm pointer-coarse:min-h-11 pointer-coarse:text-base"
            />
          </div>
          <div class="flex min-w-0 items-center gap-1">
            <Loading fallback={<span class="grow" />}>
              <ChatModelChip
                model={chat.model()}
                disabled={replying()}
                onPick={chat.pickModel}
                useDefault={
                  fresh() ? { differs: chat.modelDiffers(), reset: chat.clearModel } : undefined
                }
                thinking={chat.setup.thinking}
                onThinking={chat.setThinking}
                preset={chat.preset()}
              />
            </Loading>
            <span class="grow" />
            <AttachChip
              items={readable()}
              adder={adder}
              onRemove={(id) => setAttachments((l) => l.filter((x) => x.id !== id))}
              onFiles={attach}
              images={chat.readsImages()}
              documents={chat.readsDocuments()}
            />
            <CharactersChip characters={chat.characters()} onCharacters={chat.setCharacters} />
            <ToolsChip servers={chat.setup.servers} onServers={chat.setServers} />
            <ChatSettingsChip
              instructions={chat.setup.instructions}
              onInstructions={chat.setInstructions}
              variety={chat.setup.variety}
              onVariety={chat.setVariety}
              enhance={{
                enhance: chat.setup.enhance,
                enhanceAddOns: chat.setup.enhanceAddOns,
              }}
              onEnhance={chat.setEnhance}
              presets={chat.presets()}
              preset={chat.preset()}
              onPreset={chat.applyPreset}
              setup={chat.setup}
              onSavePreset={chat.savePreset}
              room={props.conversation?.roomLeft}
              summary={summary()}
              onSummary={() => correctSummary(summary() ?? "", conversation)}
            />
            <Show when={replying()}>
              <Button
                variant="secondary"
                label="Stop"
                onClick={() => props.conversation && stop.mutate(props.conversation.id)}
              >
                <Icon of={Square} class="fill-current" />
              </Button>
            </Show>
            <Button
              type="submit"
              label="Send"
              title={noModel()}
              disabled={!sendable()}
              onPointerDown={(e: PointerEvent) => e.preventDefault()}
            >
              <Icon of={ArrowUp} />
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}
