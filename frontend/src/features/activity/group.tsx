import {
  ArrowDownToLine,
  ArrowUpToLine,
  ChevronDown,
  Pause,
  Play,
  RotateCw,
  Square,
  X,
} from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import {
  useGroupCancelWaiting,
  useGroupClearFailed,
  useGroupRetryFailed,
  useGroupRetryHeld,
  useGroupStop,
  useMove,
  usePauseGroup,
} from "../../queries/jobs";
import { useModelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { confirmAction } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton, type MenuItem } from "../../ui/menu";
import { createReorder, Grip, MoveButtons, type Drag, type MoveActions } from "../../ui/reorder";
import { Reveal } from "../../ui/reveal";
import { LinkIcon } from "../../ui/text-link";
import { useOriginThread } from "../viewer/origin";
import { pauseRun } from "./about";
import { failure, placedBlock, runTitle, type Entry } from "./model";
import { JobRow, type RowContext } from "./rows";
import { speedLabel, useSpeedItem } from "./speed";

/** A run of several jobs within its section's box: a collapsible disclosure row saying what it is, its model and "N of M Done" with its actions, then its jobs. */
export function RunGroup(props: {
  entry: Entry;
  /** How many of its jobs show, as the opening panel mounts rows a few a frame. */
  rows: number;
  ctx: RowContext;
  drag?: Drag;
  move?: MoveActions;
}) {
  const speed = useSpeedItem();
  const pause = usePauseGroup(),
    stop = useGroupStop(),
    cancelWaiting = useGroupCancelWaiting(),
    retry = useGroupRetryFailed(),
    retryHeld = useGroupRetryHeld(),
    clear = useGroupClearFailed(),
    move = useMove();
  const id = () => props.entry.group;
  const held = () => props.ctx.held.includes(id());
  const heldModels = () =>
    props.entry.section === "Waiting" ? props.ctx.heldModels.filter((h) => h.group === id()) : [];
  // A run opens where it was made: its chat, comparison, Dream project or Iterate trail.
  const originThread = useOriginThread();
  const thread = () => {
    const t = originThread(props.entry.jobs[0]);
    return t?.href.startsWith("/") ? t : undefined;
  };
  const named = useModelName();
  const models = useModels();
  // A run on one model names it here rather than on each of its jobs. What it is sits on the first
  // line and its progress and GPU mode on the second so neither crowds the other on narrow screens.
  const what = () =>
    [runTitle(props.entry), !props.entry.comparison && named(props.entry.jobs[0].model)]
      .filter(Boolean)
      .join(" · ");
  const gpuModes = () => {
    const active = props.entry.jobs.filter((j) => j.status === "running" || j.status === "queued");
    return [
      ...new Set(
        active
          .map((j) => speedLabel(j, !!models.data?.find((m) => m.id === j.model)?.twoWays))
          .filter(Boolean),
      ),
    ];
  };
  // A run whose jobs share GPUs in different ways says so on each of them instead.
  const mixed = () => gpuModes().length > 1;
  const state = () =>
    [
      `${props.entry.done} of ${props.entry.total} Done`,
      !mixed() && gpuModes()[0],
      held() && "Paused",
    ]
      .filter(Boolean)
      .join(" · ");
  const title = (linked: boolean) => (
    <span class="flex min-w-0 flex-col leading-snug">
      <span class="flex min-w-0 items-center text-foreground">
        <span class="truncate">{what()}</span>
        <Show when={linked}>
          <LinkIcon />
        </Show>
      </span>
      <span class="truncate font-normal text-muted tabular-nums">{state()}</span>
    </span>
  );
  const [open, setOpen] = createSignal(true);
  const has = (status: string) => props.entry.jobs.some((j) => j.status === status);
  // Waiting jobs inside a multi-job set can also be reordered individually by click or drag.
  const waitingIds = createMemo(
    () => props.entry.jobs.filter((j) => j.status === "queued").map((j) => String(j.id)),
    { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) },
  );
  const canReorderChildren = () => props.entry.section === "Waiting" && waitingIds().length > 1;
  const moveChild = (order: string[], movedId: string) => {
    const at = order.indexOf(movedId);
    const idNum = Number(movedId);
    const below = order[at + 1];
    const above = order[at - 1];
    const target = below ? { before: [Number(below)] } : { after: [Number(above)] };
    return move.mutate(placedBlock(props.ctx.line, [idNum], target));
  };
  const childReorder = createReorder(
    waitingIds,
    () => true,
    (order, movedId) => void moveChild(order, movedId).catch(childReorder.reset),
  );
  createEffect(waitingIds, () => childReorder.reset());
  const shownJobs = createMemo(() => {
    const list = props.entry.jobs.slice(0, props.rows);
    const order = childReorder.order();
    if (!order || !canReorderChildren()) return list;
    const byId = new Map(list.map((j) => [String(j.id), j]));
    const next = order.map((k) => byId.get(k)).filter((j): j is (typeof list)[number] => !!j);
    const rest = list.filter((j) => !order.includes(String(j.id)));
    return [...next, ...rest];
  });
  const childMove = (jobId: number): MoveActions | undefined => {
    if (!canReorderChildren()) return undefined;
    const at = waitingIds().indexOf(String(jobId));
    if (at < 0) return undefined;
    const swap = (delta: number | "front" | "back") => {
      const current = waitingIds();
      const idx = current.indexOf(String(jobId));
      if (idx < 0) return;
      const to = delta === "front" ? 0 : delta === "back" ? current.length - 1 : idx + delta;
      if (to < 0 || to >= current.length || to === idx) return;
      const next = [...current];
      next.splice(to, 0, ...next.splice(idx, 1));
      void moveChild(next, String(jobId)).catch(() => {});
    };
    return {
      canUp: at > 0,
      canDown: at < waitingIds().length - 1,
      onUp: () => swap(-1),
      onDown: () => swap(1),
      onFront: () => swap("front"),
      onBack: () => swap("back"),
    };
  };
  const moveMenuItems = (): MenuItem[] => [
    ...(props.move?.onFront && props.move.canUp
      ? [
          {
            label: "Move to Front",
            icon: <Icon of={ArrowUpToLine} />,
            onSelect: props.move.onFront,
          },
        ]
      : []),
    ...(props.move?.onBack && props.move.canDown
      ? [
          {
            label: "Move to Back",
            icon: <Icon of={ArrowDownToLine} />,
            onSelect: props.move.onBack,
          },
        ]
      : []),
  ];
  const menuItems = (): MenuItem[] => {
    const moveRows = moveMenuItems();
    if (props.entry.dream) return moveRows;
    return [
      ...moveRows,
      {
        label: held() ? "Resume Run" : "Pause Run",
        description: pauseRun(held()),
        divider: moveRows.length > 0,
        icon: <Icon of={held() ? Play : Pause} class="fill-current" />,
        onSelect: () => pause.mutate({ group: id(), paused: !held() }),
      },
      ...speed(props.entry.jobs),
      {
        label: "Clear Failed",
        icon: <Icon of={X} />,
        divider: true,
        disabled: !has("failed"),
        onSelect: () => clear.mutate(id()),
      },
      {
        label: "Retry Failed",
        icon: <Icon of={RotateCw} />,
        disabled: !props.entry.jobs.some((j) => j.status === "failed" && j.retryable),
        onSelect: () => retry.mutate(id()),
      },
      {
        label: "Stop Waiting",
        description: "Stops what hasn't started.",
        icon: <Icon of={Square} class="fill-current" />,
        danger: true,
        divider: true,
        disabled: !has("queued"),
        onSelect: () =>
          confirmAction({
            title: "Stop Waiting",
            action: "Stop Waiting",
            body: "This run's waiting generations won't start. What's running carries on.",
            danger: true,
            run: () => cancelWaiting.mutate(id()),
          }),
      },
      {
        label: "Stop Run",
        icon: <Icon of={Square} class="fill-current" />,
        danger: true,
        onSelect: () =>
          confirmAction({
            title: "Stop Run",
            action: "Stop Run",
            body: "This run's waiting and running generations stop. Results already saving are kept.",
            danger: true,
            run: () => stop.mutate(id()),
          }),
      },
    ];
  };
  return (
    <div data-order={props.drag?.at()}>
      <div class="flex min-h-11 items-center gap-2 py-2">
        <button
          type="button"
          aria-expanded={open() ? "true" : "false"}
          aria-label={open() ? "Collapse Run" : "Expand Run"}
          title={open() ? "Collapse Run" : "Expand Run"}
          onClick={() => setOpen((o) => !o)}
          class="flex size-7 shrink-0 cursor-pointer touch-target items-center justify-center rounded-md text-muted outline-none hover:text-foreground focus-visible:status-focused"
        >
          <Icon
            of={ChevronDown}
            class={[
              "size-4 transition-transform duration-(--duration-fast) ease-(--ease-out)",
              !open() && "-rotate-90",
            ]}
          />
        </button>
        <div class="min-w-0 grow text-xs font-medium">
          <Show when={thread()} fallback={title(false)}>
            {(t) => (
              <a
                href={t().href}
                title={t().label}
                onClick={() => props.ctx.close()}
                class="block min-w-0 hover:underline"
              >
                {title(true)}
              </a>
            )}
          </Show>
        </div>
        <div class="flex shrink-0 items-center">
          <MoveButtons label="Run" move={props.move} />
          <Show when={props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
          <Show when={menuItems().length}>
            <Menu
              label="More"
              trigger={(p) => <MoreButton {...p} size="sm" />}
              items={menuItems()}
            />
          </Show>
        </div>
      </div>
      <Show when={heldModels().length}>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2 pl-9">
          <For each={heldModels()} keyed={(h) => h.model}>
            {(h) => (
              <p class="w-full text-xs text-danger">
                {`${named(h().model)} failed twice, so the rest wait. ${failure({ kind: props.entry.jobs[0].kind, error: h().error })}`}
              </p>
            )}
          </For>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => retryHeld.mutate({ group: id(), other: false })}
          >
            Try Again
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => retryHeld.mutate({ group: id(), other: true })}
          >
            Switch Model
          </Button>
        </div>
      </Show>
      <Reveal when={open()}>
        <div
          data-reorder={canReorderChildren() ? "" : undefined}
          class="divide-y divide-separator border-t border-separator"
        >
          <For each={shownJobs()} keyed={(j) => j.id}>
            {(job) => (
              <JobRow
                job={job()}
                ctx={props.ctx}
                run={props.entry}
                mixed={mixed()}
                drag={canReorderChildren() ? childReorder.drag(String(job().id)) : undefined}
                move={childMove(job().id)}
              />
            )}
          </For>
        </div>
      </Reveal>
    </div>
  );
}
