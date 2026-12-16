import { Ellipsis } from "lucide";
import { createEffect, createMemo, For, Show } from "solid-js";

import {
  useClearFailed,
  useMove,
  usePauseQueue,
  useQueueJobs,
  useQueueState,
  useRetryFailed,
  useStopAll,
} from "../../queries/jobs";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { createReorder } from "./drag";
import { GroupRow } from "./group";
import { Notices } from "./health";
import {
  entries,
  linePositions,
  movable,
  newPositions,
  SECTIONS,
  shifted,
  type Section,
} from "./model";
import { JobRow, type RowContext } from "./rows";

function Jobs(props: { close: () => void }) {
  const jobs = useQueueJobs(),
    state = useQueueState();
  const ctx = (): RowContext => ({
    held: state.data?.heldGroups ?? [],
    line: linePositions(jobs.data ?? []),
    shift: (id, by) => move.mutate(shifted(jobs.data ?? [], id, by)),
    close: props.close,
  });
  const move = useMove();
  const base = createMemo(() => entries(jobs.data ?? []));
  const reorder = createReorder(
    () =>
      base()
        .filter(movable)
        .map((e) => e.id),
    (ids) => {
      const byId = new Map(base().map((e) => [e.id, e]));
      move.mutate(newPositions(ids.flatMap((id) => byId.get(id)!.jobs)));
    },
  );
  createEffect(
    () => jobs.data,
    () => reorder.reset(),
  );
  // Movable rows take the dragged order in their own slots; the rest stay put.
  const rows = createMemo(() => {
    const order = reorder.order();
    if (!order) return base();
    const byId = new Map(base().map((e) => [e.id, e]));
    const next = [...order];
    return base().map((e) => (movable(e) ? byId.get(next.shift()!)! : e));
  });
  const sections = () =>
    (Object.keys(SECTIONS) as Section[]).filter((s) => rows().some((e) => e.section === s));
  return (
    <>
      <Notices />
      <Show when={rows().length} fallback={<Empty class="py-6">The queue is empty.</Empty>}>
        <For each={sections()}>
          {(s) => {
            const list = () => rows().filter((e) => e.section === s);
            return (
              <section aria-label={SECTIONS[s]} class="pt-3 first:pt-1">
                <h3 class="flex gap-1.5 text-xs text-muted">
                  {SECTIONS[s]}
                  <span class="tabular-nums">{list().reduce((n, e) => n + e.jobs.length, 0)}</span>
                </h3>
                <ul class="divide-y divide-separator">
                  {/* Keyed by entry, so a progress update keeps each row, and its open menu, in place. */}
                  <For each={list()} keyed={(e) => e.id}>
                    {(e) => {
                      const drag = () => (movable(e()) ? reorder.drag(e().id) : undefined);
                      return (
                        <Show
                          when={e().total > 1}
                          fallback={<JobRow job={e().jobs[0]!} ctx={ctx()} drag={drag()} />}
                        >
                          <GroupRow entry={e()} ctx={ctx()} drag={drag()} />
                        </Show>
                      );
                    }}
                  </For>
                </ul>
              </section>
            );
          }}
        </For>
      </Show>
    </>
  );
}

/** The whole queue's actions in one menu: Pause or Resume (administrators), Retry Failed, Clear Failed and Stop All. */
export function Actions() {
  const me = useMe(),
    state = useQueueState(),
    jobs = useQueueJobs();
  const pause = usePauseQueue(),
    retry = useRetryFailed(),
    clear = useClearFailed(),
    stop = useStopAll();
  const failed = () => (jobs.data ?? []).some((j) => j.status === "failed");
  return (
    <Menu
      label="Queue Actions"
      trigger={(p) => (
        <Button {...p} variant="ghost" size="sm" label="Queue Actions">
          <Icon of={Ellipsis} />
        </Button>
      )}
      items={[
        ...(isAdmin(me)
          ? [
              {
                label: state.data?.paused ? "Resume Queue" : "Pause Queue",
                onSelect: () => pause.mutate(!state.data?.paused),
              },
            ]
          : []),
        {
          label: "Retry Failed",
          divider: isAdmin(me),
          disabled: !failed(),
          onSelect: () => retry.mutate(undefined),
        },
        {
          label: "Clear Failed",
          disabled: !failed(),
          onSelect: () => clear.mutate(undefined),
        },
        {
          label: "Stop All",
          danger: true,
          divider: true,
          disabled: !jobs.data?.length,
          onSelect: () =>
            stop.mutate((jobs.data ?? []).filter((j) => j.status !== "failed").map((j) => j.id)),
        },
      ]}
    />
  );
}

/** The queue's popover body: notices, then Running, Waiting and Failed, each with its count. */
export default function QueuePanel(props: { close: () => void }) {
  return <Jobs close={props.close} />;
}
