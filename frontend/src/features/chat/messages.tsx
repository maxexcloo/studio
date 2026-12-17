import { createEffect, createMemo, createSignal, flush, For, Match, Show, Switch } from "solid-js";

import type { ChatMessage } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import {
  thoughtSecs,
  useChat,
  useDeleteMessage,
  useDrafts,
  useRegenerate,
} from "../../queries/chat";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Mine, Queued, Reply, Thinking } from "./bubbles";
import { deletingMessage, setDeletingMessage } from "./current";
import { useGenerationModels } from "./generation";
import { Markdown } from "./markdown";
import { useChatModel } from "./model";
import { TurnResults } from "./results";
import { toolOutcome } from "./tools";

/** What an empty chat says, a new one or one with nothing said yet. */
export const NEW_CHAT = "Ask anything, or describe an image to make.";

// Rows a chat mounts as it opens, about two screens, then one more at a time as the reader nears
// the top, so each mount fits in a frame or two.
const OPENING = 4;
const MORE = 1;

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
  const { routing } = useGenerationModels();
  const remove = useDeleteMessage();
  const drafts = useDrafts();
  const draft = () => (drafts.isSuccess ? drafts.data[props.id] : undefined);
  const messages = createMemo(() => (chat.data.messages ?? []).filter((m) => !m.queue));
  // Messages sent mid-reply wait below it, in order.
  const queued = createMemo(() => (chat.data.messages ?? []).filter((m) => m.queue));
  const running = () => chat.data.conversation.status === "running";
  const lastTurn = () => messages().at(-1)?.turn;
  const lastAsk = () => messages().findLast((m) => m.role === "user")?.id ?? 0;
  // Tool messages show inside the call that asked for them, by the asking message and call ID,
  // since models may reuse call IDs from one reply to the next.
  const results = createMemo(() => {
    const map = new Map<string, string>();
    let asker = 0;
    for (const m of messages()) {
      if (m.role === "assistant") asker = m.id;
      else if (m.role === "tool" && m.tool_call_id)
        map.set(`${asker}:${m.tool_call_id}`, m.content ?? "");
    }
    return map;
  });
  // Chats an earlier Studio imported kept their calls but not what they returned: the first
  // Generate call left with no runs shows the chat's media.
  const lost = createMemo(() => {
    for (const m of messages())
      for (const call of m.tool_calls ?? []) {
        const key = `${m.id}:${call.id}`;
        const result = results().get(key);
        if (call.function.name !== "generate" || result === undefined) continue;
        const outcome = toolOutcome(result);
        if (!outcome.error && !outcome.jobs.length) return key;
      }
  });
  const replyText = (turn: string) =>
    messages()
      .filter((m) => m.turn === turn && m.role === "assistant" && m.content)
      .map((m) => m.content)
      .join("\n\n");
  // The first message the model still sees, when earlier ones fell outside its context.
  const contextStart = () => {
    const from = chat.data.conversation.contextFrom ?? 0;
    return messages().some((m) => m.id < from)
      ? messages().find((m) => m.id >= from)?.id
      : undefined;
  };
  const turnJobs = (turn: string) =>
    messages().flatMap((m) =>
      m.turn === turn && m.role === "tool" ? toolOutcome(m.content).jobs : [],
    );
  // A reply's versions are on its first message, after the user message it answers.
  const replyVersions = (m: ChatMessage) => {
    const list = messages();
    let at = list.findIndex((x) => x.id === m.id);
    while (at > 0 && list[at - 1]!.role !== "user") at--;
    return list[at]?.versions;
  };
  // Only the newest rows mount as a chat opens; earlier ones mount one at a time as the reader
  // nears the top, keyed so mounted rows stay, with the view held in place. The window starts at a
  // message, so new ones join it without unmounting any; a message to show (the first unread)
  // mounts with all after it.
  const [mounted, setMounted] = createSignal({ id: "", first: 0 }, { ownedWrite: true });
  const start = () => {
    const list = messages();
    const first = mounted().id === props.id ? mounted().first : list.at(-OPENING)?.id;
    const at = list.findIndex((m) => m.id >= Math.min(first ?? 0, props.from ?? Infinity));
    return at < 0 ? Math.max(0, list.length - OPENING) : at;
  };
  // The window pins to its first message once the chat shows.
  createEffect(
    () => (mounted().id === props.id ? undefined : messages()[start()]?.id),
    (first) => {
      if (first) setMounted({ id: props.id, first });
    },
  );
  const shown = createMemo(() => messages().slice(start()));
  let top: HTMLDivElement | undefined;
  createEffect(start, (at) => {
    if (!at || !top) return;
    const watch = new IntersectionObserver(
      ([e]) => {
        const el = props.scroller();
        if (!e.isIntersecting || !el) return;
        // A reader already at the very top (a tap on the tab, a long fling) stays there as the
        // earlier rows arrive, so it reaches the start; anyone else keeps their place.
        const below = el.scrollTop > 0 ? el.scrollHeight - el.scrollTop : undefined;
        setMounted({ id: props.id, first: messages()[Math.max(0, at - MORE)]!.id });
        flush();
        if (below !== undefined) el.scrollTop = el.scrollHeight - below;
      },
      // The window scrolls a phone's thread, whose root is then the viewport.
      { root: desktop() ? props.scroller() : null, rootMargin: "1000px 0px 0px 0px" },
    );
    watch.observe(top);
    return () => watch.disconnect();
  });

  const lastOfTurn = (m: ChatMessage) => messages().findLast((x) => x.turn === m.turn)?.id === m.id;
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
        {(m) => (
          <>
            <Show when={m().id === contextStart()}>
              <div
                role="separator"
                class="flex items-center gap-3 text-xs text-muted before:h-px before:flex-1 before:bg-separator after:h-px after:flex-1 after:bg-separator"
              >
                Earlier messages are outside this model's context
              </div>
            </Show>
            <div data-message={m().id}>
              <Switch>
                <Match when={m().role === "user"}>
                  <Mine
                    id={props.id}
                    message={m()}
                    model={model()}
                    last={m().id === lastAsk()}
                    routing={routing}
                    busy={running()}
                  />
                </Match>
                <Match when={m().role === "assistant"}>
                  <Reply
                    id={props.id}
                    message={m()}
                    results={results()}
                    text={replyText(m().turn)}
                    model={model()}
                    routing={routing}
                    ends={lastOfTurn(m()) && !(running() && m().turn === lastTurn())}
                    last={m().turn === lastTurn()}
                    recent={m().id > lastAsk()}
                    busy={running()}
                    versions={replyVersions(m())}
                    lost={lost()}
                  />
                </Match>
              </Switch>
              <Show
                when={
                  m().role === "assistant" &&
                  lastOfTurn(m()) &&
                  !(running() && m().turn === lastTurn())
                }
              >
                <TurnResults jobs={turnJobs(m().turn)} />
              </Show>
            </div>
          </>
        )}
      </For>
      <Show when={draft()}>
        {(r) => (
          <div class="space-y-2">
            <Show when={r().thinking}>
              <Thinking text={r().thinking} secs={thoughtSecs(props.id)} />
            </Show>
            <Show when={r().text}>
              <Markdown text={r().text} />
            </Show>
          </div>
        )}
      </Show>
      <Show when={running() && !draft()}>
        <p class="animate-pulse text-sm text-muted">Replying…</p>
      </Show>
      <For each={queued()}>
        {(m) => (
          <div data-message={m.id}>
            <Queued id={props.id} message={m} />
          </div>
        )}
      </For>
      <Show when={chat.data.conversation.status === "failed" && chat.data.conversation.error}>
        <div role="alert" class="flex items-center gap-2 text-sm">
          <span class="min-w-0 flex-1 text-danger">{chat.data.conversation.error}</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => regenerate.mutate({ id: props.id, model: model(), routing: routing() })}
          >
            Retry
          </Button>
        </div>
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
    </div>
  );
}
