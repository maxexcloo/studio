import { useQuery } from "@tanstack/solid-query";
import { Cpu, Pause, Play, RotateCw, Square, X } from "lucide";
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { settingsQueries } from "../../data/core";
import { GPU_USES } from "../../lib/speed";
import {
  useClearFailed,
  useMove,
  usePauseQueue,
  useQueueJobs,
  useQueueState,
  useRetryFailed,
  useStopAll,
} from "../../queries/jobs";
import { useDownloads } from "../../queries/library";
import { useModelTimes } from "../../queries/models";
import { hasPlugin, isAdmin, useMe, useSaveSetting } from "../../queries/settings";
import { uploads } from "../../queries/uploads";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { confirmAction } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { createReorder, MoveButtons, type MoveActions } from "../../ui/reorder";
import { pauseAll } from "./about";
import { RunGroup } from "./group";
import { Notices } from "./health";
import {
  entries,
  groupSections,
  isHeld,
  linePositions,
  movable,
  movableIds,
  placedBlock,
  useNow,
  waitSeconds,
  wantedJob,
  type BucketGroup,
  type Entry,
  type SectionGroup,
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
    downloads = useDownloads(),
    times = useModelTimes(),
    retry = useRetryFailed(),
    clear = useClearFailed();
  const failedJobs = () => (jobs.data ?? []).filter((j) => j.status === "failed");
  // Defer heavy list/block computation until after first paint, then mount rows a few per frame.
  const [shown, setShown] = createSignal(0);
  const ready = () => shown() > 0;
  // Places in line change only as jobs join, leave or move, so progress reuses them.
  const line = createMemo(() =>
    ready() ? linePositions(jobs.data ?? []) : new Map<number, number>(),
  );
  const paused = () => !!(state.data?.paused || state.data?.held);
  const hasWaiting = () => (jobs.data ?? []).some((j) => j.status === "queued");
  const now = useNow(() => ready() && hasWaiting() && !paused());
  const wait = createMemo(() =>
    ready() && hasWaiting() && !paused()
      ? waitSeconds(jobs.data ?? [], times.data ?? undefined, now(), (j) => isHeld(j, state.data))
      : new Map<number, number>(),
  );
  const [opened, setOpened] = createSignal(new Set<number>());
  const ctx: RowContext = {
    get held() {
      return state.data?.heldGroups ?? [];
    },
    get heldModels() {
      return state.data?.heldModels ?? [];
    },
    get line() {
      return line();
    },
    get wait() {
      return wait();
    },
    get paused() {
      return paused();
    },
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
  const ids = createMemo(() => movableIds(base()), {
    equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  });
  const entryOf = (id: string) => base().find((e) => e.id === id)!;
  /** Every row with the movable ones in `order`, in their own slots; the rest stay put. */
  const arranged = (order: string[]) => {
    const next = [...order];
    return base().map((e) => (movable(e) ? entryOf(next.shift()!) : e));
  };
  /** The rows of `e`'s bucket within `order`, the only ones it moves among. */
  const peersOf = (e: Entry, order = ids()) =>
    order.filter((id) => entryOf(id).bucket === e.bucket);
  const waitingIn = (e: Entry) => e.jobs.filter((j) => j.status === "queued").map((j) => j.id);
  /** Moves a row to the place `to` in its bucket. */
  const moveTo = async (e: Entry, to: number) => {
    const peers = peersOf(e),
      at = peers.indexOf(e.id);
    if (at < 0 || to < 0 || to >= peers.length || to === at) return;
    const target = waitingIn(entryOf(peers[to]!));
    await move.mutate(
      placedBlock(line(), waitingIn(e), to < at ? { before: target } : { after: target }),
    );
  };
  const reorder = createReorder(
    ids,
    (order) => order.every((id, i) => entryOf(id).bucket === entryOf(ids()[i]!).bucket),
    (order, id) => {
      const e = entryOf(id);
      void moveTo(e, peersOf(e, order).indexOf(id)).catch(reorder.reset);
    },
  );
  createEffect(ids, () => reorder.reset());
  const rows = createMemo(() => {
    const order = reorder.order();
    return order ? arranged(order) : base();
  });
  // Waiting and running jobs always list, finished ones a few screens at a time as the end nears, so
  // opening and closing cost the same however long the queue is.
  const [finished, setFinished] = createSignal(FINISHED_A_STEP);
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
  const [end, setEnd] = createSignal<HTMLDivElement | null>(null);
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
  // Group entries by status (Running, Waiting, Failed), and inside each section separate
  // generation types (Images, Videos, Audio, Upscales) and Dream.
  const sections = createMemo(() =>
    ready() ? groupSections(rows().slice(0, listed()), shown()) : [],
  );
  const drag = (e: Entry) => (movable(e) ? reorder.drag(e.id) : undefined);
  const entryMove = (e: Entry): MoveActions | undefined => {
    if (!movable(e)) return undefined;
    const peers = peersOf(e),
      at = peers.indexOf(e.id),
      last = peers.length - 1;
    if (at < 0 || last < 1) return undefined;
    const go = (to: number) => void moveTo(e, to).catch(() => {});
    return {
      canUp: at > 0,
      canDown: at < last,
      onUp: () => go(at - 1),
      onDown: () => go(at + 1),
      onFront: () => go(0),
      onBack: () => go(last),
    };
  };
  const bucketMove = (sec: SectionGroup, bucket: BucketGroup): MoveActions | undefined => {
    if (sec.section !== "Waiting" || bucket.dream) return undefined;
    const movableBuckets = sec.buckets.filter((b) => !b.dream && b.waitingIds.length > 0);
    const at = movableBuckets.findIndex((b) => b.bucket === bucket.bucket);
    if (at < 0 || movableBuckets.length <= 1) return undefined;
    const swap = (targetIndex: number) => {
      const target = movableBuckets[targetIndex]!;
      const placement = placedBlock(
        line(),
        bucket.waitingIds,
        targetIndex < at ? { before: target.waitingIds } : { after: target.waitingIds },
      );
      void move.mutate(placement).catch(() => {});
    };
    return {
      canUp: at > 0,
      canDown: at < movableBuckets.length - 1,
      onUp: () => at > 0 && swap(at - 1),
      onDown: () => at < movableBuckets.length - 1 && swap(at + 1),
    };
  };
  return (
    <>
      <Notices close={props.close} />
      <div class="space-y-3">
        <Transfers />
        <Show
          when={(jobs.data?.length ?? 0) > 0}
          fallback={
            <Show when={!uploads().length && !downloads.data?.downloads?.length}>
              <Empty compact>No Activity</Empty>
            </Show>
          }
        >
          <div aria-label="Jobs" role="list" data-reorder class="space-y-3">
            {/* Keyed, so a progress update keeps each row, and its open menu, in place. */}
            <For each={sections()} keyed={(s) => s.section}>
              {(s) => (
                <div role="listitem">
                  <Group
                    title={s().section}
                    note={s().jobs}
                    action={
                      s().section === "Failed" ? (
                        <>
                          <Show when={failedJobs().some((j) => j.retryable)}>
                            <Button
                              variant="ghost"
                              size="sm"
                              class="gap-1.5 px-1.5 text-xs"
                              onClick={() => retry.mutate(undefined)}
                            >
                              <Icon of={RotateCw} class="size-3.5" />
                              Retry Failed
                            </Button>
                          </Show>
                          <Button
                            variant="ghost"
                            size="sm"
                            class="gap-1.5 px-1.5 text-xs"
                            onClick={() =>
                              confirmAction({
                                title: "Clear Failed",
                                action: "Clear Failed",
                                body: "Removes every failed generation from Activity. This can't be undone.",
                                danger: true,
                                run: () => clear.mutate(undefined),
                              })
                            }
                          >
                            <Icon of={X} class="size-3.5" />
                            Clear Failed
                          </Button>
                        </>
                      ) : undefined
                    }
                  >
                    <For each={s().buckets} keyed={(b) => b.bucket}>
                      {(bucket) => {
                        const showHead = () => s().buckets.length > 1 || bucket().dream;
                        const bMove = () => bucketMove(s(), bucket());
                        return (
                          <div class={showHead() ? "py-1 first:pt-0 last:pb-0" : undefined}>
                            <Show when={showHead()}>
                              <div class="flex min-h-8 items-center justify-between gap-2 border-b border-separator/60 py-1">
                                <span class="text-xs font-medium tracking-wide text-muted uppercase">
                                  {bucket().label}
                                  <span class="ml-1.5 font-normal tabular-nums">
                                    {bucket().jobs}
                                  </span>
                                </span>
                                <MoveButtons label={bucket().label} move={bMove()} />
                              </div>
                            </Show>
                            <div class="divide-y divide-separator">
                              <For each={bucket().blocks} keyed={(b) => b.entry.id}>
                                {(b) => (
                                  <Show
                                    when={b().entry.total > 1}
                                    fallback={
                                      <JobRow
                                        job={b().entry.jobs[0]!}
                                        ctx={ctx}
                                        drag={drag(b().entry)}
                                        move={entryMove(b().entry)}
                                      />
                                    }
                                  >
                                    <RunGroup
                                      entry={b().entry}
                                      rows={b().rows}
                                      ctx={ctx}
                                      drag={drag(b().entry)}
                                      move={entryMove(b().entry)}
                                    />
                                  </Show>
                                )}
                              </For>
                            </div>
                          </div>
                        );
                      }}
                    </For>
                  </Group>
                </div>
              )}
            </For>
          </div>
          <Show when={shown() >= listedJobs() && listed() < rows().length}>
            <div ref={(el) => setEnd(el)} />
          </Show>
        </Show>
      </div>
    </>
  );
}

/** Compact GPU Use indicator and switcher shown beside the queue menu for administrators. */
export function GpuUseBadge() {
  const me = useMe();
  const gpuUse = useQuery(() => ({
    ...settingsQueries.configuration(),
    enabled: isAdmin(me),
    select: (list) => list?.find((s) => s.key === "radiance.gpu-use"),
  }));
  const save = useSaveSetting();
  const current = () => {
    const s = gpuUse.data;
    if (!s) return undefined;
    const value = String(s.value || s.default || "automatic");
    const option = GPU_USES.find((o) => o.value === value);
    if (!option) return undefined;
    return {
      setting: s,
      value,
      label: option.label,
      locked: s.source === "env" || (s.source === "file" && !s.writable),
    };
  };
  return (
    <Show when={current()}>
      {(info) => (
        <Menu
          label="GPU Use"
          placement="bottom-end"
          items={() =>
            GPU_USES.map((o) => ({
              label: o.label,
              description: o.description,
              checked: o.value === info().value,
              disabled: info().locked,
              onSelect: () => save.mutate({ key: info().setting.key, value: o.value }),
            }))
          }
          trigger={(p) => (
            <Button
              {...p}
              variant="secondary"
              size="sm"
              menu
              title={`GPU Use: ${info().label}`}
              class="shrink-0 gap-1.5 px-2.5 text-xs font-medium"
            >
              <Icon of={Cpu} class="size-3.5 shrink-0 text-muted" />
              <span class="truncate">{info().label}</span>
            </Button>
          )}
        />
      )}
    </Show>
  );
}

/** The whole queue's actions in one menu: Pause or Resume and Stop All. */
export function Actions() {
  const state = useQueueState(),
    jobs = useQueueJobs(),
    me = useMe();
  const pause = usePauseQueue(),
    stop = useStopAll();
  const [confirming, setConfirming] = createSignal(false);
  // Stop All stops what is waiting or running, Dream's included, and everyone's for an administrator.
  const stoppable = () =>
    isAdmin(me) || (jobs.data ?? []).some((j) => j.status === "queued" || j.status === "running");
  return (
    <>
      <Menu
        label="More"
        trigger={(p) => <MoreButton {...p} size="sm" />}
        items={[
          {
            label: state.data?.paused ? "Resume Generations" : "Pause Generations",
            description: pauseAll(state.data?.paused),
            icon: <Icon of={state.data?.paused ? Play : Pause} class="fill-current" />,
            onSelect: () => pause.mutate(!state.data?.paused),
          },
          {
            label: "Stop All",
            icon: <Icon of={Square} class="fill-current" />,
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
            ? "Stops waiting and running generations for every account"
            : "Stops your waiting and running generations"}
          {hasPlugin(me, "dream") && ", including Dream's"}. Results already saving are kept.
        </p>
      </Confirm>
    </>
  );
}
