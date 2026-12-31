import { useNavigate } from "@solidjs/router";
import { ChevronDown, Images, Layers, Pencil, RefreshCw } from "lucide";
import { createEffect, createMemo, createSignal, Show } from "solid-js";

import type { ChatMessage, StoreJob } from "../../../api/types.gen";
import { desktop } from "../../../lib/screen/viewport";
import { isAdmin, useMe } from "../../../queries/account/settings";
import { noop } from "../../../queries/client/client";
import { useJobs } from "../../../queries/jobs/job-batch";
import { Button } from "../../../ui/buttons/button";
import { TextArea } from "../../../ui/fields/text-field";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { group, menuSection } from "../../../ui/menus/menu-items";
import { Stats } from "../../../ui/rows/stat-table";
import { Markdown } from "../../../ui/text/markdown";
import type { useItemActions } from "../../items/menus/actions";
import { Tools } from "../calls/tool";
import { fold, Unfolded } from "../calls/unfolded";
import { useWriterNames } from "../calls/writers";
import { askEdit, editAsked, setRegeneratingMessage } from "../conversation/asked";
import { useEditMessage, useRegenerate } from "../conversation/messages";
import { isSending } from "../conversation/sending";
import { thoughts } from "../conversation/thoughts";
import { forgetEdit, keepEdit, keptEdit } from "../unsent/edits";
import { Actions, makeImages, replyStats } from "./actions";
import type { MadeRun } from "./made";
import type { ReplyView } from "./replies";
import { Sent } from "./sent";
import { VersionSteps } from "./versions";

/**
 * A message's actions show on hover on desktop and on phones once it is tapped, until tapped again
 * or another version takes its row.
 */
function useTapToShow(message: () => number) {
  const [on, setOn] = createSignal(() => (message(), false));
  return {
    shows: () => desktop() || on(),
    toggle: (e: MouseEvent) => {
      const at = e.target as HTMLElement;
      // A menu the actions opened reaches the message through its portal, so only the message's own taps count.
      const own = (e.currentTarget as HTMLElement).contains(at);
      if (!desktop() && own && !at.closest("button,a,[role=button],textarea,summary,details"))
        setOn(!on());
    },
  };
}

/** What a call that was cut short shows in place of a result. */
const STOPPED = JSON.stringify({ error: "Stopped" });

/** Text folded under a muted label: a reply's reasoning or a failure's reported reason. */
const Fold = (props: { label: string; text: string; busy?: boolean }) => {
  let details!: HTMLDetailsElement;
  return (
    <details ref={details} class="group below-bars text-sm text-muted">
      <summary class="flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:status-focused">
        <span class={{ "animate-pulse": props.busy }}>{props.label}</span>
        <Icon of={ChevronDown} class="size-4 shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <Unfolded
        text={props.text}
        follow={props.busy}
        onClose={() => fold(details)}
        class="mt-1 border-l-2 border-border pl-3"
      />
    </details>
  );
};

/**
 * A failure in one plain sentence beside Retry, with what follows its first line folded away. Retry
 * waits for a retry that returns a promise.
 */
export function Failed(props: { error: string; onRetry: () => unknown }) {
  const [retrying, setRetrying] = createSignal(false);
  const retry = () => {
    setRetrying(true);
    void Promise.resolve(props.onRetry())
      .catch(() => {})
      .finally(() => setRetrying(false));
  };
  return (
    <div role="alert">
      <div class="flex items-center gap-2 text-sm">
        <span class="min-w-0 flex-1 wrap-break-word text-danger">{props.error.split("\n")[0]}</span>
        <Button
          variant="secondary"
          size="sm"
          class="shrink-0"
          disabled={retrying()}
          onClick={retry}
        >
          Retry
        </Button>
      </div>
      <Show when={props.error.split("\n").slice(1).join("\n")}>
        {(reported) => <Fold label="Details" text={reported()} />}
      </Show>
    </div>
  );
}

/** Reasoning folded away: "Thinking…" while it runs, then how long it took. */
export const Thinking = (props: { text: string; secs?: number }) => (
  <Fold
    label={props.secs === undefined ? "Thinking…" : `Thought for ${props.secs} s`}
    busy={props.secs === undefined}
    text={props.text}
  />
);

/** An assistant message: its reasoning, text and tool calls, whose results arrive as tool messages. */
export function Reply(props: {
  id: string;
  message: ChatMessage;
  /** What the thread adds to it. */
  view: ReplyView;
  model?: string;
  /** Whether its turn is finished, and is the newest one. */
  ends: boolean;
  last: boolean;
  busy: boolean;
  /** The runs the reply's jobs made. */
  made: (jobs: (StoreJob | undefined)[]) => MadeRun[];
  itemActions?: ReturnType<typeof useItemActions>;
  followUps?: () => StoreJob[];
}) {
  const regenerate = useRegenerate();
  const navigate = useNavigate();
  const tap = useTapToShow(() => props.message.id);
  const names = useWriterNames();
  const me = useMe();
  const name = () => props.message.stats?.model && names(props.view.models);
  const jobs = useJobs(() => (props.ends ? props.view.jobs : []));
  const made = createMemo(() => (props.ends ? props.made(jobs.list()) : []));
  /** A row that opens the reply's run, or lists its runs by name where it made several. */
  const runRow = (row: MenuItem, runs: MadeRun[], open: (run: MadeRun) => void): MenuItem[] =>
    runs.length > 1
      ? [
          {
            ...row,
            items: runs.map((run) => ({
              label: run.title,
              hint: String(run.count),
              onSelect: () => open(run),
            })),
          },
        ]
      : runs.map((run) => ({ ...row, onSelect: () => open(run) }));
  const runRows = () => {
    // Audio has no Review.
    const reviewed = made().filter((run) => !run.href.startsWith("/audio"));
    return group(
      menuSection([
        ...runRow({ label: "Review Run", icon: <Icon of={Layers} /> }, reviewed, (run) =>
          navigate(`${run.href}&view=review`),
        ),
        ...runRow(
          {
            label: "Show in Gallery",
            hint: made().length === 1 ? String(made()[0]!.count) : undefined,
            icon: <Icon of={Images} />,
          },
          made(),
          (run) => navigate(run.href),
        ),
      ]),
    );
  };
  return (
    <div class="group relative space-y-2" onClick={tap.toggle}>
      <Show when={thoughts[props.message.id]}>
        {(t) => <Thinking text={t().text} secs={t().secs} />}
      </Show>
      <Show when={props.message.content}>
        <Markdown text={props.message.content!} />
      </Show>
      <Tools
        calls={props.message.tool_calls ?? []}
        result={(call) =>
          props.view.results.get(call) ??
          // A call a stop or restart cut short has no result, and waits for none once its reply ends.
          (props.busy && props.last ? undefined : STOPPED)
        }
        writers={(call) => props.view.writers.get(call)}
        plan={props.view.plan}
        lost={props.view.lost}
        conversation={props.id}
        busy={props.busy}
        answerable={props.last && !props.busy}
        actions={tap.shows()}
        itemActions={props.itemActions}
        followUps={props.followUps}
      />
      <Show when={props.message.stats?.stopped}>
        <p class="text-xs text-muted">Stopped</p>
      </Show>
      <Show when={props.ends && tap.shows()}>
        <div class="flex flex-wrap items-center gap-x-2">
          <Show when={name()}>
            {/* How fast the model wrote is fleet detail, for administrators only. */}
            <p class="text-xs text-muted">{name()}</p>
            <Show when={isAdmin(me)}>
              <Stats layout="inline" stats={replyStats(props.message.stats!)} />
            </Show>
          </Show>
          <Actions
            id={props.id}
            message={props.message}
            text={props.view.text}
            busy={props.busy}
            extra={() => [
              makeImages(props.id, props.view.text),
              {
                label: "Regenerate With…",
                description: "Rewrites it on another model.",
                icon: <Icon of={RefreshCw} />,
                disabled: props.busy,
                onSelect: () => setRegeneratingMessage(props.message),
              },
              ...runRows(),
            ]}
          >
            <VersionSteps id={props.id} versions={props.view.versions} busy={props.busy} />
            <Show when={props.last}>
              <Button
                variant="ghost"
                size="sm"
                label="Regenerate"
                disabled={props.busy}
                onClick={() =>
                  regenerate.mutate({
                    id: props.id,
                    model: props.model,
                  })
                }
              >
                <Icon of={RefreshCw} />
              </Button>
            </Show>
          </Actions>
        </div>
      </Show>
    </div>
  );
}

/** What you said, in its bubble. */
export const Said = (props: { message: ChatMessage }) => (
  <Show when={props.message.content}>
    <p class="max-w-17/20 rounded-xl rounded-br-xs bg-default px-4 py-2 text-base whitespace-pre-wrap select-text [overflow-wrap:anywhere] md:text-sm">
      {props.message.content}
    </p>
  </Show>
);

/** Your message; Edit answers it again as a new version, keeping this one. */
export function Mine(props: { id: string; message: ChatMessage; model?: string; busy: boolean }) {
  const tap = useTapToShow(() => props.message.id);
  const regenerate = useRegenerate();
  const [editing, setEditing] = createSignal(false);
  createEffect(
    () => editAsked() === props.message.id,
    (on) => {
      if (on) {
        setEditing(true);
        askEdit(undefined);
      }
    },
  );
  const edit = useEditMessage();
  // Words yet to be taken, for the editor to open again with: after a reload, once the chat is back
  // from another, or as a refused edit gives the message its place back.
  const [kept, setKept] = createSignal<string>();
  // Sent from here, so its editor may take the focus again if Studio refuses it.
  let sent = false;
  const [text, setText] = createSignal(() => kept() ?? props.message.content ?? "");
  createEffect(
    () => keptEdit(props.id, props.message.id),
    (words) => {
      if (words === undefined) return;
      setKept(words);
      setEditing(true);
    },
  );
  // One sent whose answer a reload cut off: the version Studio made of it says it was taken.
  createEffect(
    () =>
      isSending(props.message)
        ? []
        : (props.message.versions?.ids?.filter((id) => id !== props.message.id) ?? []),
    (others) => {
      const { content = "" } = props.message;
      for (const id of others)
        if (keptEdit(props.id, id)?.trim() === content.trim()) forgetEdit(props.id, id);
    },
  );
  const sendable = () =>
    !!text().trim() && text() !== (props.message.content ?? "") && !props.busy && !edit.isPending;
  const type = (words: string) => {
    setText(words);
    if (words === (props.message.content ?? "")) forgetEdit(props.id, props.message.id);
    else keepEdit(props.id, props.message.id, words);
  };
  const close = () => {
    setEditing(false);
    setKept(undefined);
  };
  const cancel = () => {
    // Another tab may have typed other words, which are its own to cancel.
    if (keptEdit(props.id, props.message.id) === text()) forgetEdit(props.id, props.message.id);
    close();
    setText(props.message.content ?? "");
    edit.reset();
  };
  const save = () => {
    const { id, message, model } = props;
    const content = text().trim();
    sent = true;
    close();
    edit.mutate({ id, message, content, model }).then(() => forgetEdit(id, message.id), noop);
  };
  return (
    <div class="group relative flex flex-col items-end gap-1" onClick={tap.toggle}>
      <Sent message={props.message} />
      <Show
        when={editing()}
        fallback={
          <>
            <Said message={props.message} />
            <Show when={tap.shows() && !isSending(props.message)}>
              <Actions
                id={props.id}
                message={props.message}
                text={props.message.content ?? ""}
                align="end"
                busy={props.busy}
              >
                <VersionSteps id={props.id} versions={props.message.versions} busy={props.busy} />
                <Button
                  variant="ghost"
                  size="sm"
                  label="Retry"
                  disabled={props.busy}
                  onClick={() =>
                    regenerate.mutate({
                      id: props.id,
                      messageId: props.message.id,
                      model: props.model,
                    })
                  }
                >
                  <Icon of={RefreshCw} />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  label="Edit"
                  disabled={props.busy}
                  onClick={() => setEditing(true)}
                >
                  <Icon of={Pencil} />
                </Button>
              </Actions>
            </Show>
          </>
        }
      >
        <div class="w-full max-w-17/20 space-y-2">
          <TextArea
            hideLabel
            label="Edit Message"
            value={text()}
            onChange={type}
            ref={(el) =>
              requestAnimationFrame(() => {
                if (kept() === undefined || (sent && document.activeElement === document.body))
                  el.focus();
              })
            }
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                cancel();
              } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && sendable()) save();
            }}
          />
          <Show when={edit.error}>{(err) => <ErrorMessage>{err().message}</ErrorMessage>}</Show>
          <div class="flex justify-end gap-2">
            <Button variant="tertiary" size="sm" onClick={cancel}>
              Cancel
            </Button>
            <Button size="sm" disabled={!sendable()} onClick={save}>
              Send
            </Button>
          </div>
        </div>
      </Show>
    </div>
  );
}
