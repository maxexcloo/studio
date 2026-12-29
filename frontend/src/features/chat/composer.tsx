import { useNavigate } from "@solidjs/router";
import { ArrowUp, Square } from "lucide";
import { createEffect, createSignal, For, Loading, onCleanup, Show, untrack } from "solid-js";

import { StudioError } from "../../api/client";
import type { ChatConversation, StoreChatPreset } from "../../api/types.gen";
import { handover, setHandover } from "../../lib/handover";
import { desktop, touchOnly } from "../../lib/viewport";
import { useMcpServers } from "../../queries/account";
import { ready } from "../../queries/client";
import { connection } from "../../queries/events";
import { offered } from "../../queries/models";
import { hasPlugin, useMe, usePreferences, useSavePreferences } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { focus } from "../../ui/overlay";
import { TextArea } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { CharactersChip } from "../characters/chip";
import { AttachChip } from "./attach";
import { Attachments, useAttachments } from "./attachments";
import { askEdit, chatPrefs, draftPicked, pickDraft, saveChatPrefs } from "./current";
import { messagesOf } from "./keys";
import { ChatModelChip, useChatModel } from "./model-chip";
import {
  activePreset,
  type Extras,
  extrasOf,
  mergePresets,
  offeredPresets,
  type Preset,
  presetId,
  type Setup,
  setupOf,
  withPreset,
} from "./presets";
import {
  type ChatChange,
  createChat,
  sendMessage,
  titleFrom,
  updateChat,
  useSaveSharedPreset,
  useSharedPresets,
  useStop,
  useUpdateChat,
} from "./queries";
import { ChatSettingsChip } from "./settings-chip";
import { ToolsChip } from "./tools-chip";
import { keepUnsent, saveAllUnsent, saveUnsent } from "./unsent";

export type Failure = { message: string; retry: () => void };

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
  // A new chat's picked model is its own: the next one starts on the text model again.
  const [freshModel, setFreshModel] = createSignal<string>();
  const {
    models,
    model,
    preset: standard,
    readsImages,
    readsDocuments,
  } = useChatModel(() => props.conversation, freshModel);
  const stop = useStop();
  const navigate = useNavigate();
  const update = useUpdateChat();
  const fresh = () => props.id === "new";
  // Text stays local so typing never re-renders the thread. Each chat's unsent message is saved to
  // the account; this browser's copy paints it at once and the account's replaces it until typing
  // starts, unless this browser has text the account has yet to take.
  const [text, setText] = createSignal(
    () => (fresh() && handover()?.text) || untrack(() => chatPrefs.drafts[props.id]) || "",
  );
  const prefs = usePreferences();
  const savePrefs = useSavePreferences();
  let typedIn = "";
  createEffect(
    () => (fresh() ? prefs.data?.chatDraft : props.conversation?.unsent),
    (unsent) => {
      if (unsent === undefined || typedIn === props.id || chatPrefs.unsaved[props.id]) return;
      if (!(fresh() && handover()?.text)) setText(unsent);
    },
  );
  const saveUnsentNow = (id: string, v: string) => {
    keepUnsent(id, v);
    void saveUnsent(id);
  };
  createEffect(connection, (now) => {
    if (now === "live") saveAllUnsent();
  });
  const { attachments, setAttachments, add, attach, uploading } = useAttachments(
    () => (fresh() && handover()) || { images: [] },
    readsImages,
    readsDocuments,
  );
  // Images or PDFs the model can't read stay attached, hidden and unsent, for a model that can.
  const readable = () =>
    attachments().filter((a) => (readsImages() || !a.url) && (readsDocuments() || !a.pdf));
  let timer = 0;
  let pending: { id: string; text: string } | undefined;
  const flushPending = () => {
    if (!pending) return;
    clearTimeout(timer);
    const saved = pending;
    pending = undefined;
    saveUnsentNow(saved.id, saved.text);
  };
  onCleanup(flushPending);
  window.addEventListener("pagehide", flushPending);
  onCleanup(() => window.removeEventListener("pagehide", flushPending));
  const replying = () => props.conversation?.status === "running";

  const type = (v: string) => {
    setText(v);
    typedIn = props.id;
    clearTimeout(timer);
    const id = props.id;
    pending = { id, text: v };
    timer = window.setTimeout(() => {
      pending = undefined;
      saveUnsentNow(id, v);
    }, 500);
  };
  // A new chat keeps its Thinking, Tools, Variety and Standing Instructions until it's made; its
  // instructions start as the account's Chat Instructions, as the server's do, and all of them as
  // the preset's where Studio's text model is one.
  const [freshThinking, setFreshThinking] = createSignal<string>();
  const [freshVariety, setFreshVariety] = createSignal<string>();
  const [freshExtras, setFreshExtras] = createSignal<Extras>();
  const [pickedServers, setFreshServers] = createSignal<string[]>();
  // Until picked, a new chat's servers are those ticked for new chats.
  const me = useMe();
  const servers = useMcpServers(() => hasPlugin(me, "mcp"));
  const freshServers = () =>
    pickedServers() ??
    starting()?.servers ??
    (servers.isSuccess ? (servers.data ?? []).filter((s) => s.default).map((s) => s.id) : []);
  const [freshInstructions, setFreshInstructions] = createSignal<string>();
  // A new chat's characters start as those it was handed.
  const [freshCharacters, setFreshCharacters] = createSignal<number[]>(
    () => handover()?.characters ?? [],
  );
  const change = (c: ChatChange) =>
    props.conversation && update.mutate({ id: props.conversation.id, change: c });
  const rememberModel = (id: string) => {
    if (fresh()) setFreshModel(id);
    saveChatPrefs({ recent: [id, ...chatPrefs.recent.filter((r) => r !== id)].slice(0, 5) });
  };
  const sharedPresets = useSharedPresets();
  const saveShared = useSaveSharedPreset();
  const presets = () => mergePresets(prefs.data?.chatPresets, ready(sharedPresets));
  const named = (id?: string) => presets().find((p) => presetId(p) === id);
  // The setup a new chat starts with where Studio's text model is a preset, until a model is picked.
  const starting = () => {
    const p = fresh() ? named(standard()) : undefined;
    return p && setupOf(p);
  };
  const pickModel = (id: string) => {
    const p = named(id);
    if (p) return applyPreset(p);
    rememberModel(id);
    setFreshExtras({});
    // Another model leaves behind what only a preset sets.
    change({ model: id });
  };

  const extras = () => extrasOf(props.conversation ?? freshExtras() ?? starting() ?? {});
  // The chat's model and settings, a new chat's until it is made; each is read by itself, so only
  // what needs the model waits for the model list.
  const setup: Setup = {
    get model() {
      return model();
    },
    get thinking() {
      return props.conversation
        ? (props.conversation.thinking ?? "")
        : (freshThinking() ?? starting()?.thinking ?? "");
    },
    get instructions() {
      return props.conversation
        ? (props.conversation.instructions ?? "")
        : (freshInstructions() ?? starting()?.instructions ?? prefs.data?.chatInstructions ?? "");
    },
    get variety() {
      return props.conversation
        ? (props.conversation.variety ?? "")
        : (freshVariety() ?? starting()?.variety ?? "");
    },
    get servers() {
      return props.conversation ? (props.conversation.servers ?? []) : freshServers();
    },
    get fallbackModel() {
      return extras().fallbackModel;
    },
    get temperature() {
      return extras().temperature;
    },
    get topP() {
      return extras().topP;
    },
  };
  const preset = () => activePreset(presets(), setup);
  const applyPreset = (p: Preset) => {
    const own = setupOf(p);
    rememberModel(own.model);
    if (props.conversation) return change(own);
    setFreshThinking(own.thinking);
    setFreshInstructions(own.instructions);
    setFreshVariety(own.variety);
    setFreshServers(own.servers);
    setFreshExtras(extrasOf(own));
  };
  const savePreset = (preset: StoreChatPreset, everyone: boolean) =>
    everyone
      ? saveShared.mutate({ preset })
      : savePrefs.mutate({ chatPresets: withPreset(prefs.data?.chatPresets, preset) });

  const send = async (steer = false) => {
    const content = text().trim(),
      items = readable();
    if ((!content && !items.length) || !model() || uploading()) return;
    const body =
      content +
      items
        .filter((a) => a.text !== undefined)
        .map((a) => `\n\n\`\`\`${a.name}\n${a.text}\n\`\`\``)
        .join("");
    clearTimeout(timer);
    pending = undefined;
    setText("");
    setAttachments((l) => l.filter((a) => !items.includes(a)));
    keepUnsent(props.id, "");
    // Sending clears a chat's saved message; a new chat's is the account's to clear.
    if (fresh()) void saveUnsent("new");
    const characters = freshCharacters();
    const using = model();
    setHandover(undefined);
    props.onFailure(undefined);
    props.onSend();
    // The chat the message belongs to, which may no longer be the open one once a request ends.
    let id = props.id;
    try {
      if (id === "new") {
        const own: ChatChange = {
          ...(Object.values(extras()).some((v) => v !== undefined) && {
            model: using,
            ...extras(),
          }),
          ...(setup.thinking && { thinking: setup.thinking }),
          ...(setup.variety && { variety: setup.variety }),
          ...(freshServers().length && { servers: freshServers() }),
          ...(characters.length && { characters }),
          ...((freshInstructions() !== undefined || starting()) && {
            instructions: setup.instructions,
          }),
        };
        const made = await createChat(using, titleFrom(content));
        if (Object.keys(own).length) await updateChat(made.id, own);
        setFreshModel(undefined);
        setFreshThinking(undefined);
        setFreshVariety(undefined);
        setFreshExtras(undefined);
        setFreshServers(undefined);
        setFreshInstructions(undefined);
        setFreshCharacters([]);
        id = made.id;
        if (props.id === "new")
          navigate(`/chat/${id}`, {
            replace: true,
            scroll: false,
            state: history.state?.fromChats ? { fromChats: true } : undefined,
          });
      }
      await sendMessage(id, {
        content: body,
        images: items.flatMap((a) => (a.id ? [a.id] : [])),
        files: items.flatMap((a) => (a.fileId ? [a.fileId] : [])),
        model: using,
        steer: steer || undefined,
      });
      // After any save still under way, whose text this message has just sent.
      void saveUnsent(id);
    } catch (e) {
      saveUnsentNow(id, content);
      if (id === "new") setFreshCharacters(characters);
      // Another chat open by now stays as it is; the text waits in its own.
      if (props.id !== id) {
        toast.error(`Your message wasn't sent and waits in its chat. ${(e as Error).message}`);
        return;
      }
      // A failed send puts the text and attachments back, a refused kind marked with the reason.
      const refused = e instanceof StudioError && e.field;
      setText(content);
      setAttachments(
        items.map((a) =>
          (refused === "files" && a.file) || (refused === "images" && a.url)
            ? { ...a, error: (e as Error).message }
            : a,
        ),
      );
      props.onFailure({ message: (e as Error).message, retry: () => void send(steer) });
    }
  };
  // A handover that asks to send goes as soon as a chat model is chosen.
  createEffect(
    () => fresh() && handover()?.send && !!model(),
    (ready) => {
      if (ready) void send();
    },
  );
  // With a mouse, the box takes focus as a chat or a new chat opens; flush any pending draft for the previous chat.
  let box: HTMLTextAreaElement | undefined;
  let lastPicked = "";
  createEffect(
    () => props.id,
    () => {
      flushPending();
      typedIn = "";
      lastPicked = "";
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
      <Show when={!replying() && !text() && props.conversation?.next?.length}>
        <div class="flex gap-1.5 overflow-x-auto pb-2 [scrollbar-width:none]">
          <For each={props.conversation?.next ?? []} keyed={false}>
            {(line) => (
              <Button
                size="sm"
                variant="secondary"
                class="shrink-0"
                onClick={() => {
                  const next = line();
                  type(next);
                  requestAnimationFrame(() => {
                    if (!box) return;
                    focus(box);
                    box.setSelectionRange(next.length, next.length);
                  });
                }}
              >
                {line()}
              </Button>
            )}
          </For>
        </div>
      </Show>
      <div
        data-popup-anchor
        class="relative border border-border bg-surface nest [--nest-radius:var(--radius-xl)] [--nest-inset:--spacing(1.5)] p-(--nest-inset) focus-within:border-foreground/30"
      >
        <Attachments
          items={readable()}
          onRemove={(key) => setAttachments((l) => l.filter((x) => x.key !== key))}
        />
        <div class="flex flex-col gap-1">
          <div class="min-w-0">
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
                model={model()}
                disabled={replying()}
                onPick={pickModel}
                thinking={setup.thinking}
                onThinking={(thinking) =>
                  props.conversation ? change({ thinking }) : setFreshThinking(thinking)
                }
                preset={preset()}
              />
            </Loading>
            <span class="grow" />
            <AttachChip
              items={readable()}
              onAdd={add}
              onRemove={(id) => setAttachments((l) => l.filter((x) => x.id !== id))}
              onFiles={attach}
              images={readsImages()}
              documents={readsDocuments()}
            />
            <CharactersChip
              characters={
                props.conversation ? (props.conversation.characters ?? []) : freshCharacters()
              }
              onCharacters={(characters) =>
                props.conversation ? change({ characters }) : setFreshCharacters(characters)
              }
            />
            <ToolsChip
              servers={setup.servers}
              onServers={(servers) =>
                props.conversation ? change({ servers }) : setFreshServers(servers)
              }
            />
            <ChatSettingsChip
              instructions={setup.instructions}
              onInstructions={(instructions) =>
                props.conversation ? change({ instructions }) : setFreshInstructions(instructions)
              }
              variety={setup.variety}
              onVariety={(variety) =>
                props.conversation ? change({ variety }) : setFreshVariety(variety)
              }
              presets={offeredPresets(presets(), offered(models.data ?? [], model())).map(
                (p) => p.preset,
              )}
              preset={preset()}
              onPreset={applyPreset}
              setup={setup}
              onSavePreset={savePreset}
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
              disabled={(!text().trim() && !readable().length) || !model() || uploading()}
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
