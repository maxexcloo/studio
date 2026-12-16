import { Ellipsis, Layers } from "lucide";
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
import { jobTitle, type Entry } from "./model";
import { JobRow, origin, type RowContext } from "./rows";

/** A run of several jobs: a heading row titled by its prompt with "N of M Done" and the run's own actions, then its jobs. */
export function GroupRow(props: { entry: Entry; ctx: RowContext; drag?: Drag }) {
  const pause = usePauseGroup(),
    stop = useGroupStop(),
    cancelWaiting = useGroupCancelWaiting(),
    retry = useGroupRetryFailed(),
    clear = useGroupClearFailed();
  const id = () => props.entry.group;
  const held = () => props.ctx.held.includes(id());
  const has = (status: string) => props.entry.jobs.some((j) => j.status === status);
  const meta = () =>
    [
      `${props.entry.done} of ${props.entry.total} Done`,
      held() && "Paused",
      origin(props.entry.jobs[0]),
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <li class="py-3" {...props.drag?.li}>
      <div class="flex items-center gap-3">
        <span class="grid size-10 shrink-0 place-items-center rounded-sm bg-default text-muted">
          <Icon of={Layers} class="size-5" />
        </span>
        <p class="min-w-0 flex-1">
          <span class="block truncate text-sm font-medium">{jobTitle(props.entry.jobs[0])}</span>
          <span class="block truncate text-xs text-muted tabular-nums">{meta()}</span>
        </p>
        <div class="flex shrink-0 items-center">
          <Show when={props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
          <Show when={!props.entry.dream}>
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
                  label: "Retry Failed",
                  disabled: !props.entry.jobs.some((j) => j.status === "failed" && j.retryable),
                  onSelect: () => retry.mutate(id()),
                },
                {
                  label: "Clear Failed",
                  disabled: !has("failed"),
                  onSelect: () => clear.mutate(id()),
                },
                {
                  label: "Cancel Waiting",
                  danger: true,
                  divider: true,
                  disabled: !has("queued"),
                  onSelect: () => cancelWaiting.mutate(id()),
                },
                {
                  label: "Stop Run",
                  danger: true,
                  onSelect: () => stop.mutate(id()),
                },
              ]}
            />
          </Show>
        </div>
      </div>
      <ul class="mt-1">
        <For each={props.entry.jobs} keyed={(j) => j.id}>
          {(job) => <JobRow job={job()} ctx={props.ctx} nested />}
        </For>
      </ul>
    </li>
  );
}
