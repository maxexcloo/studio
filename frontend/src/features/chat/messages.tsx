import {
  createEffect,
  createMemo,
  createSignal,
  flush,
  For,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";

import type { ChatMessage, ChatVersions, StoreJob } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { cachedMedia } from "../../queries/media";
import { useThreadRuns } from "../../queries/runs";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Markdown } from "../../ui/markdown";
import { Modal } from "../../ui/modal";
import { MOST_CHARACTERS } from "../characters/chip";
import { useItemActions } from "../gallery/actions";
import { Sent } from "./attachments";
import { Failed, Mine, Reply, Said, Thinking } from "./bubbles";
import {
  deletingMessage,
  regeneratingMessage,
  setDeletingMessage,
  setRegeneratingMessage,
} from "./current";
import { useChatListing } from "./listing";
import { madeRuns } from "./made";
import { ChatModelList, useChatModel } from "./model-chip";
import {
  thoughts,
  thoughtSecs,
  useChat,
  useDeleteMessage,
  useDraft,
  useRegenerate,
  useSteer,
  useUpdateChat,
} from "./queries";
import { NON_GENERATION, toolOutcome } from "./tools";

const kindOf = (media: number) => cachedMedia(media)?.kind;

/** What an empty chat says, a new one or one with nothing said yet. */
export const NEW_CHAT = "No Messages";

// Rows a chat mounts as it opens, then small batches as the reader nears the top so scrolling up
// avoids one-by-one synchronous layout loops.
const OPENING = 6;
const MORE = 2;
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
  // One pass over the messages; a generate call whose result has neither jobs nor an error is lost.
  const derived = createMemo(() => {
    const list = messages();
    const results = new Map<string, string>();
    const writers = new Map<string, string[]>();
    const turnModels = new Map<string, string[]>();
    const turnParts = new Map<string, string[]>();
    const turnEnd = new Map<string, number>();
    const versionsOf = new Map<number, ChatVersions>();
    const plans = new Map<string, string>();
    const turnAudio = new Set<string>();
    const turnResults = new Map<string, string[]>();
    // Calls that list work already queued, which their turn didn't make.
    const lists = new Set<string>();
    let asker = 0;
    let firstAfterUser: ChatVersions | undefined;
    for (const m of list) {
      if (m.role === "user") {
        firstAfterUser = undefined;
      } else if (m.role === "assistant") {
        asker = m.id;
        if (m.stats?.model)
          turnModels.set(m.turn, [...(turnModels.get(m.turn) ?? []), m.stats.model]);
        if (!firstAfterUser) firstAfterUser = m.versions;
        if (firstAfterUser) versionsOf.set(m.id, firstAfterUser);
        // A turn shows only its newest plan, ticked as far as the reply got.
        for (const call of m.tool_calls ?? []) {
          if (NON_GENERATION.has(call.function.name)) lists.add(call.id);
          if (call.function.name === "plan") plans.set(m.turn, `${m.id}:${call.id}`);
          if (call.function.arguments?.includes('"audio"')) turnAudio.add(m.turn);
        }
        if (m.content) {
          const parts = turnParts.get(m.turn);
          if (parts) parts.push(m.content);
          else turnParts.set(m.turn, [m.content]);
        }
      } else if (m.role === "tool" && m.tool_call_id) {
        results.set(`${asker}:${m.tool_call_id}`, m.content ?? "");
        if (m.content && !lists.has(m.tool_call_id))
          turnResults.set(m.turn, [...(turnResults.get(m.turn) ?? []), m.content]);
        if (m.writers) writers.set(`${asker}:${m.tool_call_id}`, m.writers);
      }
      turnEnd.set(m.turn, m.id);
    }
    const turnText = new Map<string, string>();
    for (const [turn, parts] of turnParts) turnText.set(turn, parts.join("\n\n"));
    let lost: string | undefined;
    outer: for (const m of list) {
      for (const call of m.tool_calls ?? []) {
        if (call.function.name !== "generate") continue;
        const key = `${m.id}:${call.id}`;
        const result = results.get(key);
        if (result === undefined) continue;
        // Fast path: skip parsing large JSON blobs that clearly contain queued jobs or an error.
        if (result.includes('"jobs":[{') || result.includes('"error":')) continue;
        const outcome = toolOutcome(result);
        if (!outcome.error && !outcome.jobs.length) {
          lost = key;
          break outer;
        }
      }
    }
    return {
      results,
      writers,
      turnModels,
      turnText,
      turnEnd,
      versionsOf,
      lost,
      plans,
      turnAudio,
      turnResults,
    };
  });
  useChatListing(
    () => props.id,
    () => chat.data.messages ?? [],
    () => [...derived().turnResults.values()].flat(),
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
      derived().turnAudio.has(turn),
      kindOf,
    );
  // The first message the model still sees, when earlier ones fell outside its context.
  const contextStart = createMemo(() => {
    const from = chat.data.conversation.contextFrom ?? 0;
    const list = messages();
    return list.some((m) => m.id < from) ? list.find((m) => m.id >= from)?.id : undefined;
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
      if (!first) return undefined;
      return mounted().id !== props.id || first < mounted().first ? first : undefined;
    },
    (first) => {
      if (first) setMounted({ id: props.id, first });
    },
  );
  const shown = createMemo(() => messages().slice(start()));
  const hasMore = createMemo(() => start() > 0);
  const watchRoot = createMemo<HTMLElement | false>(() =>
    hasMore() && props.scroller() ? props.scroller()! : false,
  );
  let top: HTMLDivElement | undefined;
  // Keep one IntersectionObserver while earlier messages remain, instead of recreating it on every batch.
  createEffect(watchRoot, (root) => {
    if (root === false || !top) return;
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
    const reveal = (el: HTMLElement) => {
      const at = untrack(start);
      if (!at) return;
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
      // A reader already at the very top (a tap on the tab, a long fling) stays there as the
      // earlier rows arrive, so it reaches the start; anyone else keeps their place.
      const below = el.scrollTop > 0 ? el.scrollHeight - el.scrollTop : undefined;
      setMounted({
        id: props.id,
        first: untrack(messages)[batchStart(untrack(messages), at)]!.id,
      });
      flush();
      if (below !== undefined && el.scrollTop >= 0) el.scrollTop = el.scrollHeight - below;
      // If still parked near the top after mounting a batch, re-check on the next paint frame.
      if (untrack(start) > 0) {
        cancelAnimationFrame(recheck);
        recheck = requestAnimationFrame(() => {
          if (!disposed && top && untrack(start) > 0) {
            watch.unobserve(top);
            watch.observe(top);
          }
        });
      }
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
      stopWaiting();
      watch.disconnect();
    };
  });

  // What a chat opened with is history, which mounts as it was; only what comes after settles in.
  const history = createMemo<{ id: string; seen: Set<number> }>((was) => {
    const { conversation, messages: all } = chat.data;
    return was?.id === conversation.id
      ? was
      : { id: conversation.id, seen: new Set(all?.map((m) => m.id)) };
  });
  const arrives = (m: ChatMessage) => {
    const { seen } = history();
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    // A reply that streamed in already shows.
    return m.role === "user" || (!m.content && !thoughts[m.id]);
  };
  // Off screen, an earlier message skips its rendering and keeps the size it last drew at, so a
  // long thread scrolls as a short one does. It draws once first, so that size is its own and
  // nothing moves. The newest messages, which the thread follows as they grow, always draw, and a
  // tool's result draws nothing: its empty row's margins still fold into its neighbours'.
  const newest = createMemo(() => messages().at(-OPENING)?.id ?? 0);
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
      <Show when={start() > 0}>
        <div ref={top} aria-hidden="true" class="h-px" />
      </Show>
      <For each={shown()} keyed={(m) => m.id}>
        {(m) => {
          const [drawn, setDrawn] = createSignal(false);
          return (
            <>
              <Show when={m().id === contextStart()}>
                <div
                  role="separator"
                  class="flex items-center gap-3 text-xs text-muted before:h-px before:flex-1 before:bg-separator after:h-px after:flex-1 after:bg-separator"
                >
                  Earlier messages are outside this model's context
                </div>
              </Show>
              <div
                ref={() => requestAnimationFrame(() => requestAnimationFrame(() => setDrawn(true)))}
                data-message={m().id}
                class={[
                  "below-bars [contain-intrinsic-size:auto_20rem]",
                  {
                    "animate-step-in": untrack(() => arrives(m())),
                    "[content-visibility:auto]":
                      drawn() && m().id < newest() && m().role !== "tool",
                  },
                ]}
              >
                <Switch>
                  <Match when={m().role === "user"}>
                    <Mine id={props.id} message={m()} model={model()} busy={running()} />
                  </Match>
                  <Match when={m().role === "assistant"}>
                    <Reply
                      id={props.id}
                      message={m()}
                      results={derived().results}
                      writers={derived().writers}
                      models={derived().turnModels.get(m().turn) ?? []}
                      text={derived().turnText.get(m().turn) ?? ""}
                      model={model()}
                      ends={
                        derived().turnEnd.get(m().turn) === m().id &&
                        !(running() && m().turn === lastTurn())
                      }
                      last={m().turn === lastTurn()}
                      busy={running()}
                      versions={derived().versionsOf.get(m().id)}
                      jobs={(derived().turnResults.get(m().turn) ?? []).flatMap(
                        (result) => toolOutcome(result).jobs,
                      )}
                      made={(jobs) => made(m().turn, jobs)}
                      lost={derived().lost}
                      plan={derived().plans.get(m().turn)}
                      itemActions={itemActions}
                      followUps={followUps}
                    />
                  </Match>
                </Switch>
              </div>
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
              <Markdown text={r().text} />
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
      <For each={queued()}>
        {(m) => (
          <div
            data-message={m.id}
            class={["below-bars", { "animate-step-in": untrack(() => arrives(m)) }]}
          >
            <Queued id={props.id} message={m} />
          </div>
        )}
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
        open={!!deletingMessage()}
        onOpenChange={(open) => !open && setDeletingMessage(undefined)}
        title="Delete Message"
        action="Delete"
        danger
        onConfirm={() => remove.mutate({ id: props.id, messageId: deletingMessage()!.id })}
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
            disabled={steer.isPending}
            onClick={() => steer.mutate({ id: props.id, messageId: props.message.id })}
          >
            Steer
          </Button>
        </Show>
        <Button
          variant="ghost"
          size="sm"
          title="Drops this queued message."
          disabled={remove.isPending}
          onClick={() => remove.mutate({ id: props.id, messageId: props.message.id })}
        >
          Remove
        </Button>
      </div>
    </div>
  );
}
