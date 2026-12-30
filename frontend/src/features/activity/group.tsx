import { ChevronDown, Pause, Play, RotateCw, Square, X } from "lucide";
import { createEffect, createMemo, For, Show } from "solid-js";

import {
  useGroupCancelWaiting,
  useGroupClearFailed,
  useGroupRetryFailed,
  useGroupRetryHeld,
  useGroupStop,
  useMove,
  usePauseGroup,
} from "../../queries/jobs/jobs";
import { useModelName, useModels } from "../../queries/models/models";
import { Button } from "../../ui/buttons/button";
import { LinkIcon } from "../../ui/buttons/text-link";
import { Icon } from "../../ui/marks/icon";
import { Menu, MoreButton, type MenuItem } from "../../ui/menus/menu";
import { group, menuSection } from "../../ui/menus/menu-items";
import { Reveal } from "../../ui/rows/group";
import { createReorder, Grip, moveItems, type Drag, type MoveActions } from "../../ui/rows/reorder";
import { useOriginThread } from "../viewer/details/origin";
import { pauseRun } from "./about";
import { isDreamHeld, placedBlock, runModels, runTitle, type Entry } from "./model";
import { CONTROL, JobRow, type RowContext, waitReason } from "./rows";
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
    props.entry.section !== "Failed" ? props.ctx.heldModels.filter((h) => h.group === id()) : [];
  // A run opens where it was made: its chat, comparison, Dream project or Iterate trail.
  const originThread = useOriginThread();
  const thread = () => {
    const t = originThread(props.entry.jobs[0]);
    return t?.href.startsWith("/") ? t : undefined;
  };
  const named = useModelName();
  const models = useModels();
  // What its jobs share sits here rather than on each: what it is on the first line, then how far
  // it is, its model, why it waits and its GPU mode on the second, the reason giving way first.
  const what = () => runTitle(props.entry);
  // The reason most of its waiting jobs give; one that waits for something else says so itself.
  const said = createMemo(() => {
    const reasons = props.entry.jobs
      .filter((j) => j.status === "queued")
      .map((j) => waitReason(j, models.data));
    return reasons.find((r) => reasons.filter((o) => o === r).length * 2 > reasons.length);
  });
  // Its own running job is no news as a reason for the rest to wait.
  const reason = () => {
    const own = props.entry.jobs.some(
      (j) => j.status === "running" && said()?.includes(named(j.model)),
    );
    return own ? undefined : said();
  };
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
      (held() ||
        props.entry.jobs.some(
          (j) => j.status === "queued" && isDreamHeld(j, props.ctx.dreamHeld),
        )) &&
        "Paused",
      runModels(props.entry, named),
      reason(),
      !mixed() && gpuModes()[0],
    ]
      .filter(Boolean)
      .join(" · ");
  const open = () => !props.ctx.folded(props.entry.id);
  const has = (status: string) => props.entry.jobs.some((j) => j.status === status);
  // Waiting jobs inside a multi-job set can also be reordered individually by click or drag.
  const waitingIds = createMemo(
    () => props.entry.jobs.filter((j) => j.status === "queued").map((j) => String(j.id)),
    { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) },
  );
  const canReorderChildren = () => waitingIds().length > 1;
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
    return [...rest, ...next];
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
  const menuItems = (): MenuItem[] => {
    const moveRows = moveItems(props.move);
    if (props.entry.dream) return moveRows;
    const holding = menuSection([
      ...speed(props.entry.jobs),
      {
        label: held() ? "Resume Run" : "Pause Run",
        slot: "Pause Run",
        description: pauseRun(held()),
        icon: <Icon of={held() ? Play : Pause} class="fill-current" />,
        onSelect: () => pause.mutate({ group: id(), paused: !held() }),
      },
    ]);
    return [
      ...moveRows,
      ...(moveRows.length ? group(holding) : holding),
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
        label: "Stop Run",
        icon: <Icon of={Square} class="fill-current" />,
        danger: true,
        divider: true,
        onSelect: () => stop.mutate(id()),
      },
      {
        label: "Stop Waiting",
        description: "Stops what hasn't started.",
        icon: <Icon of={Square} class="fill-current" />,
        danger: true,
        disabled: !has("queued"),
        onSelect: () => cancelWaiting.mutate(id()),
      },
    ];
  };
  return (
    <div data-order={props.drag?.at()}>
      <div class="relative flex min-h-row items-center gap-3 py-2">
        <button
          type="button"
          aria-expanded={open() ? "true" : "false"}
          aria-label={open() ? "Collapse Run" : "Expand Run"}
          title={open() ? "Collapse Run" : "Expand Run"}
          onClick={() => props.ctx.fold(props.entry.id)}
          // Pressed anywhere on the header but its link and buttons, which sit above.
          class="grid w-10 shrink-0 cursor-pointer place-items-center rounded-md text-muted outline-none after:absolute after:inset-0 hover:text-foreground focus-visible:status-focused"
        >
          <Icon
            of={ChevronDown}
            class={[
              "size-4 transition-transform duration-(--duration-fast) ease-(--ease-out)",
              !open() && "-rotate-90",
            ]}
          />
        </button>
        <div class="flex min-w-0 grow flex-col text-base md:text-sm">
          <Show
            when={thread()}
            fallback={
              <span class="truncate" title={what()}>
                {what()}
              </span>
            }
          >
            {(t) => (
              <a
                href={t().href}
                title={t().label}
                onClick={() => props.ctx.close()}
                class="relative flex max-w-full items-center self-start hover:underline"
              >
                <span class="truncate">{what()}</span>
                <LinkIcon />
              </a>
            )}
          </Show>
          <span class="truncate text-xs text-muted tabular-nums">
            <span>{`${props.entry.done} of ${props.entry.total} Done`}</span>
            {state() && ` · ${state()}`}
          </span>
        </div>
        <div class="relative flex shrink-0 items-center gap-3">
          <div class={[CONTROL, "empty:hidden"]}>
            <Show when={props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
          </div>
          <Show when={menuItems().length}>
            <Menu label="More" trigger={(p) => <MoreButton {...p} />} items={menuItems()} />
          </Show>
        </div>
      </div>
      <Show when={heldModels().length}>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2 pl-13">
          <For each={heldModels()} keyed={(h) => h.model}>
            {(h) => (
              <p class="w-full text-xs text-danger">
                {`${named(h().model)} failed twice, so the rest wait. ${h().error}.`}
              </p>
            )}
          </For>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => retryHeld.mutate({ group: id(), other: true })}
          >
            Switch Model
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => retryHeld.mutate({ group: id(), other: false })}
          >
            Try Again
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
                said={said()}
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
