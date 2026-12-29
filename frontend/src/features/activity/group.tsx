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
} from "../../queries/jobs";
import { useModelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { confirmAction } from "../../ui/dialogs";
import { Reveal } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton, type MenuItem } from "../../ui/menu";
import { createReorder, Grip, moveItems, type Drag, type MoveActions } from "../../ui/reorder";
import { LinkIcon } from "../../ui/text-link";
import { useOriginThread } from "../viewer/origin";
import { pauseRun } from "./about";
import { isDreamHeld, placedBlock, runTitle, type Entry } from "./model";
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
  const modelHolds = () =>
    props.entry.section !== "Failed" ? props.ctx.heldModels.filter((h) => h.group === id()) : [];
  // Studio holds a model that keeps failing and says why; one with no error the person paused.
  const heldModels = () => modelHolds().filter((h) => h.error);
  const pausedModels = () => modelHolds().filter((h) => !h.error);
  // A run opens where it was made: its chat, comparison, Dream project or Iterate trail.
  const originThread = useOriginThread();
  const thread = () => {
    const t = originThread(props.entry.jobs[0]);
    return t?.href.startsWith("/") ? t : undefined;
  };
  const named = useModelName();
  const models = useModels();
  // What its jobs share sits here rather than on each: what it is on the first line, then how far
  // it is, why it waits, its model and GPU mode on the second.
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
  const model = () => named(props.entry.model);
  const state = () =>
    [
      (held() ||
        props.entry.jobs.some(
          (j) => j.status === "queued" && isDreamHeld(j, props.ctx.dreamHeld),
        )) &&
        "Paused",
      reason(),
      !props.entry.comparison && !reason()?.includes(model()) && model(),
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
      <For each={pausedModels()} keyed={(h) => h.model}>
        {(h) => (
          <div class="flex items-center gap-3 pb-2 pl-13">
            <p class="min-w-0 truncate text-xs text-muted">{`${named(h().model)} is paused.`}</p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => pause.mutate({ group: id(), model: h().model, paused: false })}
            >
              Resume
            </Button>
          </div>
        )}
      </For>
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
