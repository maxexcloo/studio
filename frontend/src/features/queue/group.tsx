import { Ellipsis } from "lucide";
import { For, Show } from "solid-js";

import {
  useGroupCancelWaiting,
  useGroupClearFailed,
  useGroupRetryFailed,
  useGroupStop,
  usePauseGroup,
} from "../../queries/jobs";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Grip, type Drag } from "./drag";
import type { Entry } from "./model";
import { jobTitle } from "./model";
import { JobRow, type RowContext } from "./rows";

/** A run of several jobs as one row, "N of M Done", with the run's own actions over its jobs. */
export function GroupRow(props: { entry: Entry; ctx: RowContext; drag?: Drag }) {
  const pause = usePauseGroup(),
    stop = useGroupStop(),
    cancelWaiting = useGroupCancelWaiting(),
    retry = useGroupRetryFailed(),
    clear = useGroupClearFailed();
  const id = () => props.entry.group!;
  const held = () => props.ctx.held.includes(id());
  const done = () => props.entry.total - props.entry.jobs.length;
  const has = (status: string) => props.entry.jobs.some((j) => j.status === status);
  return (
    <li class="py-2" {...props.drag?.li}>
      <div class="nest flex items-center gap-2 bg-default/60 py-(--nest-inset) pr-(--nest-inset) pl-3 [--nest-inset:--spacing(1)] [--nest-radius:var(--radius-md)]">
        <p class="flex min-w-0 flex-1 items-baseline gap-2 text-sm">
          <span class="truncate">
            {props.entry.group === undefined
              ? `Dream · ${props.entry.jobs[0].kind === "video" ? "Videos" : "Images"}`
              : jobTitle(props.entry.jobs[0])}
          </span>
          <span class="shrink-0 text-xs text-muted tabular-nums">
            {props.entry.group === undefined
              ? `${props.entry.total} Jobs`
              : `${done()} of ${props.entry.total} Done${held() ? " · Paused" : ""}`}
          </span>
        </p>
        <Show when={props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
        <Show when={props.entry.group !== undefined}>
          <Menu
            label="Run Actions"
            trigger={(p) => (
              <Button {...p} variant="ghost" size="sm" label="Run Actions">
                <Icon of={Ellipsis} />
              </Button>
            )}
            items={[
              {
                label: held() ? "Resume Run" : "Pause Run",
                onSelect: () => pause.mutate({ group: id(), paused: !held() }),
              },
              {
                label: "Cancel Waiting",
                disabled: !has("queued"),
                onSelect: () => cancelWaiting.mutate(id()),
              },
              {
                label: "Retry Failed",
                disabled: !has("failed"),
                onSelect: () => retry.mutate(id()),
              },
              {
                label: "Clear Failed",
                disabled: !has("failed"),
                onSelect: () => clear.mutate(id()),
              },
              {
                label: "Stop Run",
                danger: true,
                divider: true,
                onSelect: () => stop.mutate(id()),
              },
            ]}
          />
        </Show>
      </div>
      <ul class="divide-y divide-separator">
        <For each={props.entry.jobs}>{(job) => <JobRow job={job} ctx={props.ctx} nested />}</For>
      </ul>
    </li>
  );
}
