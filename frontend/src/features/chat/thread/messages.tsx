import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";

import type { ChatMessage, StoreJob } from "../../../api/types.gen";
import { goingTop } from "../../../lib/gestures/taps";
import { queryClient, ready } from "../../../queries/client/client";
import { useThreadRuns } from "../../../queries/jobs/runs";
import { cachedMedia } from "../../../queries/media/media";
import { Button } from "../../../ui/buttons/button";
import { TextLink } from "../../../ui/buttons/text-link";
import { Confirm } from "../../../ui/dialogs/confirm";
import { Modal } from "../../../ui/layers/modal";
import { Empty, Spinner } from "../../../ui/marks/empty";
import { Markdown } from "../../../ui/text/markdown";
import { MOST_CHARACTERS } from "../../composer/characters/character-chip";
import { useItemActions } from "../../items/menus/actions";
import { ChatModelList } from "../../models/chat-model-list";
import {
  deletingMessage,
  regeneratingMessage,
  setDeletingMessage,
  setRegeneratingMessage,
} from "../conversation/asked";
import { loadOlder } from "../conversation/cache";
import { useDeleteMessage, useRegenerate, useSteer } from "../conversation/messages";
import { useChat, useDraft, useUpdateChat } from "../conversation/queries";
import { isSending, rowOf } from "../conversation/sending";
import { thoughts, thoughtSecs } from "../conversation/thoughts";
import { Failed, Mine, Reply, Said, Thinking } from "../message/bubbles";
import { madeRuns } from "../message/made";
import { replyViews, sameView } from "../message/replies";
import { Sent } from "../message/sent";
import { useChatModel } from "../setup/chat-model";
import { correctSummary, summaryOf } from "../setup/summary";
import { useChatListing } from "./listing";
import { estimated, Row, useNearRows } from "./row-window";

const kindOf = (media: number) => cachedMedia(media)?.kind;

/** What an empty chat says, a new one or one with nothing said yet. */
export const NEW_CHAT = "No Messages";

// Rows a chat mounts as it opens, then the batches it mounts as the reader nears the top, each in a
// frame of its own that lays out once. A row far out of view gives up its content again (`Row`).
const OPENING = 6;
const MORE = 8;
/** How many messages are left above when the page before them is read. */
const AHEAD = 16;
/** Where the batch before `at` starts: up to MORE messages, ending at the first that ran tools, whose results are a card of tiles. */
function batchStart(list: ChatMessage[], at: number) {
  let first = at;
  while (first > 0 && at - first < MORE) if (list[--first]!.tool_calls?.length) break;
  return first;
}

/** A conversation's messages, the reply being written, any failure, and the line where the model's memory starts. */
export function Messages(props: {
  id: string;
  /** The thread's scroller, none while another view has the window. */
  scroller: () => HTMLElement | undefined;
  from?: number;
}) {
  const chat = useChat(() => props.id);
  const { model } = useChatModel(() => chat.data.conversation);
  const regenerate = useRegenerate();
  const remove = useDeleteMessage();
  const update = useUpdateChat();
  const draftQuery = useDraft(() => props.id);
  const draft = () => (draftQuery.isSuccess ? draftQuery.data : undefined);
  const [followUps, setFollowUps] = createSignal<StoreJob[]>([]);
  const itemActions = useItemActions({
    onJob: (j) => setFollowUps((list) => [...list, j]),
    // A person given a result's picture can stay in the chat they came from.
    onCharacter: ({ id: made }) => {
      const { id, characters: kept = [] } = chat.data.conversation;
      return kept.length < MOST_CHARACTERS && !kept.includes(made)
        ? {
            label: "Keep in Chat",
            onClick: () => update.mutate({ id, change: { characters: [...kept, made] } }),
          }
        : undefined;
    },
  });
  const messages = createMemo(() => (chat.data.messages ?? []).filter((m) => !m.queue));
  // Messages sent mid-reply wait below it, in order.
  const queued = createMemo(() => (chat.data.messages ?? []).filter((m) => m.queue));
  const running = () => chat.data.conversation.status === "running";
  const lastTurn = () => messages().at(-1)?.turn;
  const derived = createMemo(() => replyViews(messages()));
  useChatListing(
    () => props.id,
    () => !chat.data.nextBefore,
    () => chat.data.messages ?? [],
    () => derived().made,
    followUps,
  );
  // The chat's runs in the gallery, for each reply's Show in Gallery.
  const runs = useThreadRuns(() => ({ origin: "chat", "origin-ref": props.id }));
  const made = (turn: string, jobs: (StoreJob | undefined)[]) =>
    madeRuns(
      { id: props.id, title: chat.data.conversation.title },
      turn,
      ready(runs) ?? [],
      jobs,
      derived().audio.has(turn),
      kindOf,
    );
  // The first message the model still sees, when earlier ones fell outside its context.
  const contextStart = createMemo(() => {
    const from = chat.data.conversation.contextFrom ?? 0;
    const list = messages().filter((m) => !isSending(m));
    const outside = list.some((m) => m.id < from) || (chat.data.nextBefore && list[0]?.id === from);
    return outside ? list.find((m) => m.id >= from)?.id : undefined;
  });
  // Only the newest rows mount as a chat opens; earlier ones mount in small batches as the reader
  // nears the top, keyed so mounted rows stay, with the view held in place. The window starts at a
  // message, so new ones join it without unmounting any; a message to show (the first unread)
  // mounts with all after it.
  const [mounted, setMounted] = createSignal({ id: "", first: 0 });
  const start = createMemo(() => {
    const list = messages();
    const first = mounted().id === props.id ? mounted().first : list.at(-OPENING)?.id;
    const at = list.findIndex((m) => m.id >= Math.min(first ?? 0, props.from ?? Infinity));
    return at < 0 ? Math.max(0, list.length - OPENING) : at;
  });
  // Pin the window to its first mounted message, and lower it whenever a search/unread jump reaches earlier.
  createEffect(
    () => {
      const first = messages()[start()]?.id;
      // One still being sent is yet to have the ID it keeps.
      if (!first || first < 0) return undefined;
      return mounted().id !== props.id || first < mounted().first ? first : undefined;
    },
    (first) => {
      if (first) setMounted({ id: props.id, first });
    },
  );
  const shown = createMemo(() => messages().slice(start()));
  const hasMore = createMemo(() => start() > 0 || !!chat.data.nextBefore);
  const watched = createMemo(
    () => {
      const root = hasMore() && props.scroller();
      return root ? { id: props.id, root } : undefined;
    },
    { equals: (a, b) => a?.id === b?.id && a?.root === b?.root },
  );
  let top: HTMLDivElement | undefined;
  // Keep one IntersectionObserver while a chat's earlier messages remain, instead of recreating it on
  // every batch. Another chat starts its own, as the read under way is the last one's.
  createEffect(watched, (watching) => {
    if (!watching || !top) return;
    const { id, root } = watching;
    let waiting: (() => void) | undefined;
    let waitingOn: EventTarget | undefined;
    const stopWaiting = () => {
      if (!waiting || !waitingOn) return;
      waitingOn.removeEventListener("scroll", waiting);
      waiting = undefined;
      waitingOn = undefined;
    };
    let disposed = false;
    let recheck = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let loading = false;
    let parked = false;
    // Looks again on the next frame, as the observer reports only what changes.
    const again = () => {
      cancelAnimationFrame(recheck);
      recheck = requestAnimationFrame(() => {
        if (disposed || !top) return;
        watch.unobserve(top);
        watch.observe(top);
      });
    };
    const load = (el: HTMLElement) => {
      if (loading) return;
      loading = true;
      loadOlder(queryClient, id).then(
        () => {
          loading = false;
          // A reader waiting at the very top keeps their place, not the top; one sent there goes on.
          if (parked && props.id === id && el.scrollTop === 0 && !goingTop(el)) el.scrollTop = 1;
          parked = false;
          again();
        },
        () => {
          loading = false;
          retry = setTimeout(again, 3000);
        },
      );
    };
    const reveal = (el: HTMLElement) => {
      const at = untrack(start);
      const more = untrack(() => !!chat.data.nextBefore);
      if (!at && !more) return;
      // Skip scrollTop clamping while iOS/macOS is rubber-banding above the top (scrollTop < 0).
      if (el.scrollTop < 0) {
        if (!waiting) {
          waiting = () => {
            if (el.scrollTop < 0) return;
            stopWaiting();
            reveal(el);
          };
          waitingOn = el;
          waitingOn.addEventListener("scroll", waiting, { passive: true });
        }
        return;
      }
      // A thread resting at its end shows the newest messages alone, however near its top is (a
      // result card is short until its tiles load); earlier ones wait for a scroll away from it.
      if (
        el.scrollHeight > el.clientHeight &&
        el.scrollHeight - el.scrollTop - el.clientHeight < 2
      ) {
        if (!waiting) {
          waiting = () => {
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 2) return;
            stopWaiting();
            if (!top) return;
            watch.unobserve(top);
            watch.observe(top);
          };
          waitingOn = el;
          waitingOn.addEventListener("scroll", waiting, { passive: true });
        }
        return;
      }
      if (at <= AHEAD && more) load(el);
      if (!at) {
        parked = true;
        return;
      }
      // The thread keeps the reader's place as these arrive (`hold`), but for one at the very top (a
      // tap on the tab, a long fling), who stays there and so reaches the start.
      const list = untrack(messages);
      setMounted({ id, first: list[batchStart(list, at)]!.id });
      again();
    };
    const watch = new IntersectionObserver(
      ([e]) => {
        const el = props.scroller();
        if (!e?.isIntersecting || !el) return;
        reveal(el);
      },
      // The window scrolls a phone's thread, whose root is then the viewport.
      {
        root,
        rootMargin: "1000px 0px 0px 0px",
      },
    );
    watch.observe(top);
    return () => {
      disposed = true;
      cancelAnimationFrame(recheck);
      clearTimeout(retry);
      stopWaiting();
      watch.disconnect();
    };
  });

  // What a chat opened with is history, which mounts as it was; only what comes after settles in.
  const history = createMemo<{ id: string; last: number; seen: Set<number> }>((was) => {
    const { conversation, messages: all } = chat.data;
    if (was?.id === conversation.id) return was;
    const read = (all ?? []).filter((m) => !isSending(m)).map((m) => m.id);
    return { id: conversation.id, last: Math.max(0, ...read), seen: new Set(read) };
  });
  const arrives = (m: ChatMessage) => {
    const { last, seen } = history();
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    // Earlier messages read later are history too.
    if (!isSending(m) && m.id < last) return false;
    // A reply that streamed in already shows.
    return m.role === "user" || (!m.content && !thoughts[m.id]);
  };
  // Off screen, an earlier message skips its rendering and keeps the size it last drew at, so a
  // long thread scrolls as a short one does. It draws once first, so that size is its own and
  // nothing moves. The newest messages, which the thread follows as they grow, always draw, and a
  // tool's result draws nothing: its empty row's margins still fold into its neighbours'.
  const newest = createMemo(() => new Set(messages().slice(-OPENING).map(rowOf)));
  const watch = useNearRows(() => props.scroller());
  // Opened at a message far back, the rows well after it wait for the reader at a guessed height.
  const distant = (id: number) => {
    if (props.from === undefined) return false;
    const list = messages();
    const at = list.findIndex((m) => m.id >= props.from!);
    return at >= 0 && !newest().has(id) && list.findIndex((m) => rowOf(m) === id) > at + AHEAD;
  };
  // A chat with nothing said yet reads as a new one does, not as a blank page.
  const empty = () => !messages().length && !running();
  return (
    <div
      role="log"
      aria-label="Messages"
      aria-busy={running() ? "true" : undefined}
      class={["space-y-4", { "flex flex-1 flex-col": empty() }]}
    >
      <Show when={empty()}>
        <Empty>{NEW_CHAT}</Empty>
      </Show>
      <Show when={hasMore()}>
        <div
          ref={top}
          aria-hidden="true"
          class={chat.data.nextBefore ? "grid h-8 place-items-center" : "h-px"}
        >
          <Show when={chat.data.nextBefore}>
            <Spinner />
          </Show>
        </div>
      </Show>
      <For each={shown()} keyed={rowOf}>
        {(m) => {
          const row = untrack(() => rowOf(m()));
          const view = createMemo(() => derived().views.get(m().id), { equals: sameView });
          const last = createMemo(() => m().turn === lastTurn());
          const arriving = untrack(() => arrives(m()));
          return (
            <>
              <Show when={m().id === contextStart()}>
                <div class="flex items-center gap-3 text-xs text-muted before:h-px before:flex-1 before:bg-separator after:h-px after:flex-1 after:bg-separator">
                  <Show
                    when={summaryOf(chat.data)}
                    fallback="Earlier messages are outside this model's context"
                  >
                    {(summary) => (
                      <TextLink
                        onClick={() => correctSummary(summary(), () => chat.data.conversation)}
                      >
                        Earlier messages are summarised
                      </TextLink>
                    )}
                  </Show>
                </div>
              </Show>
              <Row
                message={m().id}
                watch={watch}
                arriving={arriving}
                height={untrack(() =>
                  m().role !== "tool" && distant(row) ? estimated : undefined,
                )}
                rests={!newest().has(row) && m().role !== "tool"}
              >
                <Switch>
                  <Match when={m().role === "user"}>
                    <Mine id={props.id} message={m()} model={model()} busy={running()} />
                  </Match>
                  <Match when={m().role === "assistant" && view()}>
                    {(view) => (
                      <Reply
                        id={props.id}
                        message={m()}
                        view={view()}
                        model={model()}
                        ends={view().ends && !(running() && last())}
                        last={last()}
                        busy={running()}
                        made={(jobs) => made(m().turn, jobs)}
                        itemActions={itemActions}
                        followUps={followUps}
                      />
                    )}
                  </Match>
                </Switch>
              </Row>
            </>
          );
        }}
      </For>
      <Show when={draft()}>
        {(r) => (
          <div class="animate-step-in space-y-2">
            <Show when={r().thinking}>
              <Thinking text={r().thinking} secs={thoughtSecs(props.id)} />
            </Show>
            <Show when={r().text}>
              <Markdown text={r().text} streaming />
            </Show>
          </div>
        )}
      </Show>
      <Show when={running() && (!draft() || chat.data.conversation.waiting)}>
        <div class="animate-step-in">
          <p class="animate-pulse text-sm text-muted">
            {chat.data.conversation.waiting || "Replying…"}
          </p>
        </div>
      </Show>
      <For each={queued()} keyed={rowOf}>
        {(m) => {
          const arriving = untrack(() => arrives(m()));
          return (
            <div data-message={m().id} class={["below-bars", { "animate-step-in": arriving }]}>
              <Queued id={props.id} message={m()} />
            </div>
          );
        }}
      </For>
      <Show when={chat.data.conversation.status === "failed" && chat.data.conversation.error}>
        {(error) => (
          <Failed
            error={error()}
            onRetry={() =>
              regenerate.mutate({
                id: props.id,
                model: model(),
                continue: true,
              })
            }
          />
        )}
      </Show>
      <Confirm
        open={deletingMessage()}
        onOpenChange={(open) => !open && setDeletingMessage(undefined)}
        title="Delete Message"
        action="Delete"
        danger
        onConfirm={(m) => remove.mutate({ id: props.id, messageId: m.id })}
      >
        {deletingMessage()?.role === "user"
          ? "The message and its reply are deleted."
          : "The reply is deleted."}
      </Confirm>
      <Modal
        open={!!regeneratingMessage()}
        onOpenChange={(open) => !open && setRegeneratingMessage(undefined)}
        title="Regenerate With"
        size="sm"
      >
        <Show when={regeneratingMessage()}>
          {(m) => (
            <ChatModelList
              model={m().stats?.model ?? model() ?? ""}
              onPick={(picked) => {
                const messageId = m().id;
                setRegeneratingMessage(undefined);
                regenerate.mutate({
                  id: props.id,
                  model: picked,
                  messageId,
                });
              }}
            />
          )}
        </Show>
      </Modal>
    </div>
  );
}

/**
 * A message waiting for the reply to end. Steer sends it into the reply at its next step, or
 * straight away when none is running; Remove drops it.
 */
function Queued(props: { id: string; message: ChatMessage }) {
  const remove = useDeleteMessage();
  const steer = useSteer();
  return (
    <div class="flex flex-col items-end gap-1 opacity-60">
      <Sent message={props.message} small />
      <Said message={props.message} />
      <div class="flex gap-0.5 text-muted">
        <Show when={props.message.queue !== "steer"}>
          <Button
            variant="ghost"
            size="sm"
            title="Sends this into the reply at its next step."
            disabled={steer.isPending || isSending(props.message)}
            onClick={() => steer.mutate({ id: props.id, messageId: props.message.id })}
          >
            Steer
          </Button>
        </Show>
        <Button
          variant="ghost"
          size="sm"
          title="Drops this queued message."
          disabled={remove.isPending || isSending(props.message)}
          onClick={() => remove.mutate({ id: props.id, messageId: props.message.id })}
        >
          Remove
        </Button>
      </div>
    </div>
  );
}
