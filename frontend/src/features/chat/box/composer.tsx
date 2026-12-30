import { useNavigate } from "@solidjs/router";
import { ArrowUp, Square } from "lucide";
import { createEffect, createSignal, For, Loading, onCleanup, Show, untrack } from "solid-js";

import { StudioError } from "../../../api/client";
import type { ChatConversation, StoreChatPreset } from "../../../api/types.gen";
import { handover, setHandover } from "../../../app/openers/handover";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { desktop, touchOnly } from "../../../lib/screen/viewport";
import { connection } from "../../../queries/account/events";
import { useMcpServers } from "../../../queries/account/mcp";
import {
  hasPlugin,
  useMe,
  usePreferences,
  useSavePreferences,
} from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import { offered } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { TextArea } from "../../../ui/fields/text-field";
import { focus } from "../../../ui/layers/overlay";
import { Icon } from "../../../ui/marks/icon";
import { toast } from "../../../ui/notices/toast";
import { Fold, useFolding } from "../../../ui/rows/fold";
import { CharactersChip } from "../../composer/characters/character-chip";
import { chatPrefs, saveChatPrefs } from "../../models/chat-prefs";
import { type Preset, presetId } from "../../models/chat-presets";
import { askEdit, draftPicked, pickDraft } from "../conversation/asked";
import { useStop } from "../conversation/messages";
import { type ChatChange, messagesOf, useUpdateChat } from "../conversation/queries";
import { forgetChat, type Outgoing, sendMessage, startChat, titleFrom } from "../conversation/send";
import { useChatModel } from "../setup/chat-model";
import { ChatModelChip } from "../setup/model-chip";
import {
  activePreset,
  type Extras,
  extrasOf,
  mergePresets,
  offeredPresets,
  type Setup,
  setupOf,
  withPreset,
} from "../setup/presets";
import { useSaveSharedPreset, useSharedPresets } from "../setup/queries";
import { ChatSettingsChip } from "../setup/settings-chip";
import { ToolsChip } from "../setup/tools-chip";
import { type Attachment, useAttachments } from "../unsent/attachments";
import {
  forgetUnsent,
  isUnsaved,
  keepUnsent,
  noteUnsent,
  putBack as textPutBack,
  saveAllUnsent,
  saveUnsent,
  setPutBack,
  unsentText,
} from "../unsent/unsent";
import { AttachChip } from "./attach";
import { Attachments } from "./attachments";

/** A failed send, shown in the chat it was sent from ("new" for one that never started). */
export type Failure = { chat: string; message: string; retry: () => void };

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
  // A new chat's picked model is its own: the next one starts on the text model again.
  const [freshModel, setFreshModel] = createSignal<string>();
  const {
    known,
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
    () => (fresh() && handover()?.text) || untrack(() => unsentText(props.id)),
  );
  const prefs = usePreferences();
  const savePrefs = useSavePreferences();
  let typedIn = "";
  createEffect(
    () => (fresh() ? prefs.data?.chatDraft : props.conversation?.unsent),
    (unsent) => {
      if (unsent === undefined || typedIn === props.id || (fresh() && handover()?.text)) return;
      // Text yet to be saved may be another tab's, which shows here too.
      setText(isUnsaved(props.id) ? unsentText(props.id) : unsent);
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
  const attached = useFolding(() => !!readable().length && readable());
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
  // This box may be gone, its width's layout with it, by the time a send it started fails.
  let gone = false;
  onCleanup(() => (gone = true));
  createEffect(textPutBack, (back) => {
    if (back?.chat !== props.id || (fresh() && handover()?.text)) return;
    // What was typed since is part of it.
    clearTimeout(timer);
    pending = undefined;
    setText(unsentText(props.id));
  });
  window.addEventListener("pagehide", flushPending);
  onCleanup(() => window.removeEventListener("pagehide", flushPending));
  const replying = () => props.conversation?.status === "running";
  const offering = () => !replying() && !text() && !!props.conversation?.next?.length;
  const next = useFolding(() => offering() && props.conversation?.next);

  const type = (v: string) => {
    setText(v);
    const id = props.id;
    typedIn = id;
    // At once, so a message box made anew, as when a phone is turned, has every key.
    noteUnsent(id, v);
    clearTimeout(timer);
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

  /** Attachments put back after a failed send, a refused kind marked with the reason. */
  const putBack = (items: Attachment[], e: unknown) => {
    const refused = e instanceof StudioError && e.field;
    return items.map((a) =>
      (refused === "files" && a.file) || (refused === "images" && a.url)
        ? { ...a, error: (e as Error).message }
        : a,
    );
  };
  const joined = (...parts: (string | undefined)[]) =>
    parts.filter((part) => part?.trim()).join("\n\n");
  /** The chat Studio is still making, which takes its next message once it has. */
  const [making, setMaking] = createSignal<string>();
  /** The chat Studio refused to make, put right once its address has gone. */
  let refused: { id: string; items: Attachment[]; failure: Failure } | undefined;

  /** Why nothing can be sent for want of a model. */
  const noModel = () =>
    model()
      ? undefined
      : known().length
        ? "Choose a model to send this."
        : (props.noModels ?? "Loading Models");
  const send = async (steer = false) => {
    const content = text().trim(),
      items = readable(),
      using = model();
    if ((!content && !items.length) || uploading() || making() === props.id) return;
    const blocked = noModel();
    if (blocked) return void toast.error(blocked);
    const message: Outgoing = {
      content:
        content +
        items
          .filter((a) => a.text !== undefined)
          .map((a) => `\n\n\`\`\`${a.name}\n${a.text}\n\`\`\``)
          .join(""),
      images: items.flatMap((a) => (a.id ? [a.id] : [])),
      files: items.flatMap((a) => (a.stored ? [a.stored] : [])),
    };
    clearTimeout(timer);
    pending = undefined;
    setText("");
    setAttachments((l) => l.filter((a) => !items.includes(a)));
    keepUnsent(props.id, "");
    props.onFailure(undefined);
    props.onSend();
    if (fresh()) return start(content, message, items, using);
    // The chat the message belongs to, which may no longer be the open one once the request ends.
    const id = props.id;
    /** Puts the message back as its chat's unsent text, before any typed since. */
    const restore = () => {
      flushPending();
      const back = joined(content, unsentText(id));
      saveUnsentNow(id, back);
      return back;
    };
    // Once: the reload that follows cuts the request off, which would fail it and put it back again.
    let left = false;
    const answered = onAccountReset(() => {
      left = true;
      restore();
    });
    try {
      await sendMessage(id, { ...message, model: using, steer: steer || undefined });
      // After any save still under way, whose text this message has just sent.
      void saveUnsent(id);
    } catch (e) {
      if (left) return;
      const reason = (e as Error).message,
        back = restore();
      // Another chat open by now stays as it is; the text waits in its own.
      if (gone || props.id !== id) {
        setPutBack({ chat: id });
        toast.error(`Your message wasn't sent and waits in its chat. ${reason}`);
        return;
      }
      setText(back);
      setAttachments((l) => [...putBack(items, e), ...l]);
      props.onFailure({ chat: id, message: reason, retry: () => void send(steer) });
    } finally {
      answered();
    }
  };
  /** Starts a chat with its first message; it opens at once, and one Studio refuses goes back to New Chat. */
  const start = async (content: string, message: Outgoing, items: Attachment[], using: string) => {
    // Sending clears a chat's saved message; a new chat's is the account's to clear.
    void saveUnsent("new");
    const characters = freshCharacters();
    const was = {
      extras: freshExtras(),
      instructions: freshInstructions(),
      model: freshModel(),
      servers: pickedServers(),
      thinking: freshThinking(),
      variety: freshVariety(),
    };
    const setFresh = (to: Partial<typeof was>, kept: number[]) => {
      setFreshModel(to.model);
      setFreshThinking(to.thinking);
      setFreshVariety(to.variety);
      setFreshExtras(to.extras);
      setFreshServers(to.servers);
      setFreshInstructions(to.instructions);
      setFreshCharacters(kept);
    };
    const own: ChatChange = {
      ...(Object.values(extras()).some((v) => v !== undefined) && extras()),
      ...(setup.thinking && { thinking: setup.thinking }),
      ...(setup.variety && { variety: setup.variety }),
      ...(freshServers().length && { servers: freshServers() }),
      ...(characters.length && { characters }),
      ...((freshInstructions() !== undefined || starting()) && {
        instructions: setup.instructions,
      }),
    };
    const { id, made } = startChat({ ...own, model: using, title: titleFrom(content) }, message);
    setMaking(id);
    setHandover(undefined);
    setFresh({}, []);
    const go = (to: string) =>
      navigate(`/chat/${to}`, {
        replace: true,
        scroll: false,
        state: history.state?.fromChats ? { fromChats: true } : undefined,
      });
    go(id);
    /** Puts the message back in New Chat, with what was typed in either chat since. */
    const restore = () => {
      flushPending();
      saveUnsentNow("new", joined(content, unsentText(id), unsentText("new")));
      forgetUnsent(id);
    };
    // Once, as in `send`.
    let left = false;
    const answered = onAccountReset(() => {
      left = true;
      restore();
    });
    try {
      await made;
      setMaking((now) => (now === id ? undefined : now));
      void saveUnsent(id);
    } catch (e) {
      if (left) return;
      setMaking((now) => (now === id ? undefined : now));
      const reason = (e as Error).message;
      const open = gone ? location.pathname === `/chat/${id}` : props.id === id;
      restore();
      setFresh(was, characters);
      if (!open || gone) {
        if (open) go("new");
        setPutBack({ chat: "new" });
        setTimeout(() => forgetChat(id));
        toast.error(`Your message wasn't sent and waits in New Chat. ${reason}`);
        return;
      }
      const failure = { chat: "new", message: reason, retry: () => void send() };
      refused = { id, items: putBack(items, e), failure };
      go("new");
    } finally {
      answered();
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
    (id) => {
      flushPending();
      typedIn = "";
      lastPicked = "";
      if (refused && id !== refused.id) {
        const { failure, id: gone, items } = refused;
        refused = undefined;
        setTimeout(() => forgetChat(gone));
        if (id === "new") {
          setAttachments((l) => [...items, ...l]);
          props.onFailure(failure);
        }
      }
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
      <div
        data-popup-anchor
        class="relative border border-border bg-surface nest [--nest-radius:var(--radius-xl)] [--nest-inset:--spacing(1.5)] p-(--nest-inset) focus-within:border-foreground/30"
      >
        <Fold open={!!readable().length}>
          <Attachments
            items={attached() ?? []}
            onRemove={(key) => setAttachments((l) => l.filter((x) => x.key !== key))}
          />
        </Fold>
        <div class="flex flex-col gap-1">
          <div
            class="min-w-0"
            // Typing that leaves the text as it was, as pasting over it does, changes nothing for the
            // box to report, yet makes it this browser's.
            onInput={(e) => {
              if (typedIn !== props.id) type((e.target as HTMLTextAreaElement).value);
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
              presets={offeredPresets(presets(), offered(known(), model())).map((p) => p.preset)}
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
              title={noModel()}
              disabled={
                (!text().trim() && !readable().length) ||
                !model() ||
                uploading() ||
                making() === props.id
              }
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
