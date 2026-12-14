import { ChevronDown, ChevronRight, Ellipsis, Pause, Play } from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import {
  useClearFailed,
  useMove,
  usePauseQueue,
  useQueueJobs,
  useQueueState,
  useRetryFailed,
  useStopAll,
} from "../../queries/jobs";
import { useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { createReorder } from "./drag";
import { GroupRow } from "./group";
import { Connection } from "./health";
import {
  entries,
  focused,
  linePositions,
  movable,
  newPositions,
  SECTIONS,
  setFocused,
  shifted,
  type Section,
} from "./model";
import { JobRow, type RowContext } from "./rows";

// Which sections are open, kept while the app runs.
const [opened, setOpened] = createSignal<Partial<Record<Section, boolean>>>({});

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
      <Connection />
      <Show when={rows().length} fallback={<Empty class="py-6">The queue is empty.</Empty>}>
        <For each={sections()}>
          {(s) => {
            const list = () => rows().filter((e) => e.section === s);
            // Running stays open by default so live progress shows at a glance.
            const open = () =>
              (opened()[s] ?? s === "running") ||
              list().some((e) => e.jobs.some((j) => j.id === focused()));
            const toggle = () => {
              if (open()) setFocused(undefined);
              setOpened((o) => ({ ...o, [s]: !open() }));
            };
            return (
              <section>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-expanded={open() ? "true" : "false"}
                  onClick={toggle}
                  class="w-full justify-start"
                >
                  <Icon of={open() ? ChevronDown : ChevronRight} class="text-muted" />
                  {SECTIONS[s]}
                  <Chip size="sm" tone={s === "failed" ? "danger" : "default"}>
                    {list().reduce((n, e) => n + e.jobs.length, 0)}
                  </Chip>
                </Button>
                <Show when={open()}>
                  <ul class="divide-y divide-separator">
                    <For each={list()}>
                      {(e) => {
                        const drag = () => (movable(e) ? reorder.drag(e.id) : undefined);
                        return e.total > 1 ? (
                          <GroupRow entry={e} ctx={ctx()} drag={drag()} />
                        ) : (
                          <JobRow job={e.jobs[0]} ctx={ctx()} drag={drag()} />
                        );
                      }}
                    </For>
                  </ul>
                </Show>
              </section>
            );
          }}
        </For>
      </Show>
    </>
  );
}

/** Pause or Resume (admins), then Retry Failed, Clear Failed and Stop All. */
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
    <div class="flex items-center">
      <Show when={me.data?.role === "administrator"}>
        <Button size="sm" variant="ghost" onClick={() => pause.mutate(!state.data?.paused)}>
          <Icon of={state.data?.paused ? Play : Pause} />
          {state.data?.paused ? "Resume" : "Pause"}
        </Button>
      </Show>
      <Menu
        label="Queue Actions"
        trigger={(p) => (
          <Button {...p} variant="ghost" size="sm" label="Queue Actions">
            <Icon of={Ellipsis} />
          </Button>
        )}
        items={[
          {
            label: "Retry Failed",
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
    </div>
  );
}

/** The queue's popover body: every job. */
export default function QueuePanel(props: { close: () => void }) {
  return <Jobs close={props.close} />;
}
