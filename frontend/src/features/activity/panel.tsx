import { Ellipsis, Pause, Play, RotateCw, Square, X } from "lucide";
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";

import {
  useClearFailed,
  useMove,
  usePauseQueue,
  useQueueJobs,
  useQueueState,
  useRetryFailed,
  useStopAll,
} from "../../queries/jobs";
import { useFiles } from "../../queries/library";
import { isAdmin, useMe } from "../../queries/settings";
import { uploads } from "../../queries/uploads";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { confirmAction } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { createReorder } from "./drag";
import { RunGroup } from "./group";
import { Notices } from "./health";
import {
  entries,
  heading,
  linePositions,
  movable,
  inLanes,
  newPositions,
  shifted,
  wantedJob,
  type Entry,
} from "./model";
import { JobRow, type RowContext } from "./rows";
import { Transfers } from "./transfers";

const ROWS_A_FRAME = 4;
// Finished jobs listed at first and per step as the end nears, a few screens' worth.
const FINISHED_A_STEP = 40;

/** The element that scrolls `el`, so the end's watch reaches ahead within it. */
function scrollerOf(el: HTMLElement) {
  for (let p = el.parentElement; p; p = p.parentElement)
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  return null;
}

/** The queue's popover body: notices, then one list of runs in queue order. */
export default function QueuePanel(props: { close: () => void }) {
  const jobs = useQueueJobs(),
    state = useQueueState(),
    files = useFiles();
  // Defer heavy list/block computation until after first paint, then mount rows a few per frame.
  const [shown, setShown] = createSignal(0, { ownedWrite: true });
  const ready = () => shown() > 0;
  // Places in line change only as jobs join, leave or move, so progress reuses them.
  const line = createMemo(() =>
    ready() ? linePositions(jobs.data ?? []) : new Map<number, number>(),
  );
  const [opened, setOpened] = createSignal(new Set<number>());
  const ctx: RowContext = {
    get held() {
      return state.data?.heldGroups ?? [];
    },
    get line() {
      return line();
    },
    shift: (id, by) => move.mutate(shifted(jobs.data ?? [], id, by)),
    close: () => props.close(),
    open: (id) => opened().has(id),
    toggle: (id) =>
      setOpened((ids) => {
        const next = new Set(ids);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
  };
  const move = useMove();
  const base = createMemo(() => (ready() ? entries(jobs.data ?? [], state.data?.done) : []));
  // Progress leaves the movable rows as they are, so a drag in hand survives it.
  const ids = createMemo(
    () =>
      base()
        .filter(movable)
        .map((e) => e.id),
    {
      equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
    },
  );
  const reorder = createReorder(ids, (ids) => {
    const byId = new Map(base().map((e) => [e.id, e]));
    // A refused move changes no job, so the rows return to the queue's order here.
    const waiting = ids.flatMap((id) => byId.get(id)!.jobs.filter((j) => j.status === "queued"));
    // The server runs images before videos and direct work before Chat's, so a drop across those returns.
    if (!inLanes(waiting)) return reorder.reset();
    move.mutate(newPositions(waiting)).catch(reorder.reset);
  });
  createEffect(ids, () => reorder.reset());
  // Movable rows take the dragged order in their own slots; the rest stay put.
  const rows = createMemo(() => {
    const order = reorder.order();
    if (!order) return base();
    const byId = new Map(base().map((e) => [e.id, e]));
    const next = [...order];
    return base().map((e) => (movable(e) ? byId.get(next.shift()!)! : e));
  });
  // Waiting and running jobs always list, finished ones a few screens at a time as the end nears, so
  // opening and closing cost the same however long the queue is.
  const [finished, setFinished] = createSignal(FINISHED_A_STEP, { ownedWrite: true });
  const listed = createMemo(() => {
    let jobs = 0,
      last = 0;
    rows().forEach((e, i) => {
      jobs += e.jobs.length;
      const active = e.jobs.some((j) => j.status !== "failed");
      if (active || jobs <= finished() || e.jobs.some((j) => j.id === wantedJob())) last = i + 1;
    });
    return last || Math.min(rows().length, 1);
  });
  const listedJobs = () =>
    rows()
      .slice(0, listed())
      .reduce((n, e) => n + e.jobs.length, 0);
  const [end, setEnd] = createSignal<HTMLDivElement | null>(null, { ownedWrite: true });
  // Watching afresh after each step catches an end still in view.
  createEffect(
    () => [end(), finished()] as const,
    ([el]) => {
      if (!el) return;
      const watch = new IntersectionObserver(
        ([e]) => e?.isIntersecting && setFinished((n) => n + FINISHED_A_STEP),
        { root: scrollerOf(el), rootMargin: "800px" },
      );
      watch.observe(el);
      return () => watch.disconnect();
    },
  );
  onSettled(() => {
    let frame = requestAnimationFrame(() => {
      setShown(ROWS_A_FRAME);
      frame = requestAnimationFrame(next);
    });
    const next = () => {
      if (shown() >= listedJobs()) return setShown(Infinity);
      setShown((n) => n + ROWS_A_FRAME);
      frame = requestAnimationFrame(next);
    };
    return () => cancelAnimationFrame(frame);
  });
  // Every job sits in a headed group: a run of several jobs in its own, and the single jobs between
  // runs in one for each neighbouring origin, in the list's order, keyed by the group above it, so a
  // job listing at its top keeps the rows below (and an open one) in place.
  const blocks = createMemo(() => {
    if (!ready()) return [];
    const out: { id: string; run?: Entry; rows: number; title?: string; singles: Entry[] }[] = [];
    let left = shown();
    for (const e of rows().slice(0, listed())) {
      if (left <= 0) break;
      const last = out.at(-1),
        title = heading(e.jobs[0]);
      if (e.total > 1) out.push({ id: e.id, run: e, rows: left, singles: [] });
      else if (last?.title === title) last.singles.push(e);
      else
        out.push({ id: `${title} after ${last?.id ?? "none"}`, rows: left, title, singles: [e] });
      left -= e.jobs.length;
    }
    return out;
  });
  const drag = (e: Entry) => (movable(e) ? reorder.drag(e.id) : undefined);
  return (
    <>
      <Notices close={props.close} />
      <Transfers />
      <Show
        when={(jobs.data?.length ?? 0) > 0}
        fallback={
          <Show when={!uploads().length && !files.data?.downloads?.length}>
            <Empty compact>No Activity</Empty>
          </Show>
        }
      >
        <div aria-label="Jobs" role="list" data-reorder class="space-y-3">
          {/* Keyed, so a progress update keeps each row, and its open menu, in place. */}
          <For each={blocks()} keyed={(b) => b.id}>
            {(b) => (
              <div role="listitem">
                <Show
                  when={b().run}
                  fallback={
                    <Group title={b().title}>
                      <For each={b().singles} keyed={(e) => e.id}>
                        {(e) => <JobRow job={e().jobs[0]!} ctx={ctx} drag={drag(e())} />}
                      </For>
                    </Group>
                  }
                >
                  {(run) => <RunGroup entry={run()} rows={b().rows} ctx={ctx} drag={drag(run())} />}
                </Show>
              </div>
            )}
          </For>
        </div>
        <Show when={shown() >= listedJobs() && listed() < rows().length}>
          <div ref={(el) => setEnd(el)} />
        </Show>
      </Show>
    </>
  );
}

/** The whole queue's actions in one menu: Pause or Resume, Retry Failed, Clear Failed and Stop All. */
export function Actions() {
  const state = useQueueState(),
    jobs = useQueueJobs(),
    me = useMe();
  const pause = usePauseQueue(),
    retry = useRetryFailed(),
    clear = useClearFailed(),
    stop = useStopAll();
  const [confirming, setConfirming] = createSignal(false);
  const failed = () => (jobs.data ?? []).filter((j) => j.status === "failed");
  // Stop All stops what is waiting or running, Dream's included, and everyone's for an administrator.
  const stoppable = () =>
    isAdmin(me) || (jobs.data ?? []).some((j) => j.status === "queued" || j.status === "running");
  return (
    <>
      <Menu
        label="Activity Actions"
        trigger={(p) => (
          <Button {...p} variant="ghost" size="sm" label="Activity Actions">
            <Icon of={Ellipsis} />
          </Button>
        )}
        items={[
          {
            label: state.data?.paused ? "Resume Generations" : "Pause Generations",
            description: state.data?.paused
              ? "Starts your waiting work again."
              : "Holds your waiting work; what is running finishes.",
            icon: <Icon of={state.data?.paused ? Play : Pause} />,
            onSelect: () => pause.mutate(!state.data?.paused),
          },
          {
            label: "Clear Failed",
            description: "Removes every failed generation from the list.",
            icon: <Icon of={X} />,
            divider: true,
            disabled: !failed().length,
            onSelect: () =>
              confirmAction({
                title: "Clear Failed",
                action: "Clear Failed",
                body: "Removes every failed generation from Activity. This can't be undone.",
                danger: true,
                run: () => clear.mutate(undefined),
              }),
          },
          {
            label: "Retry Failed",
            description: "Queues every failed generation again.",
            icon: <Icon of={RotateCw} />,
            disabled: !failed().some((j) => j.retryable),
            onSelect: () => retry.mutate(undefined),
          },
          {
            label: "Stop All",
            description: "Cancels everything waiting and running.",
            icon: <Icon of={Square} />,
            danger: true,
            divider: true,
            disabled: !stoppable(),
            onSelect: () => setConfirming(true),
          },
        ]}
      />
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title="Stop All Generations"
        action="Stop All"
        danger
        onConfirm={() => stop.mutate(undefined)}
      >
        <p>
          {isAdmin(me)
            ? "Stops waiting and running generations for every account, including Dream's."
            : "Stops your waiting and running generations, including Dream's."}{" "}
          Results already saving are kept.
        </p>
      </Confirm>
    </>
  );
}
