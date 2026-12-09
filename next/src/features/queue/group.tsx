import { Ellipsis } from "lucide";
import { For } from "solid-js";

import {
  useGroupCancelWaiting,
  useGroupClearFailed,
  useGroupRetryFailed,
  useGroupStop,
  usePauseGroup,
} from "../../queries/jobs";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import type { Entry } from "./model";
import { jobTitle } from "./model";
import { JobRow, type RowContext } from "./rows";

/** A run of several jobs as one row, "N of M Done", with the run's own actions over its jobs. */
export function GroupRow(props: { entry: Entry; ctx: RowContext }) {
  const pause = usePauseGroup(),
    stop = useGroupStop(),
    cancelWaiting = useGroupCancelWaiting(),
    retry = useGroupRetryFailed(),
    clear = useGroupClearFailed();
  const id = () => props.entry.group;
  const held = () => props.ctx.held.includes(id());
  const done = () => props.entry.total - props.entry.jobs.length;
  const has = (status: string) => props.entry.jobs.some((j) => j.status === status);
  return (
    <li class="py-2">
      <div class="flex items-center gap-2 rounded-md bg-default/60 py-1 pr-1 pl-3">
        <p class="flex min-w-0 flex-1 items-baseline gap-2 text-sm">
          <span class="truncate">{jobTitle(props.entry.jobs[0])}</span>
          <span class="shrink-0 text-xs text-muted tabular-nums">
            {done()} of {props.entry.total} Done{held() ? " · Paused" : ""}
          </span>
        </p>
        <Menu
          label="Run Actions"
          trigger={(p) => (
            <button
              {...p}
              type="button"
              aria-label="Run Actions"
              class="button button--ghost button--sm button--icon-only"
            >
              <Icon of={Ellipsis} class="size-4" />
            </button>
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
            { label: "Retry Failed", disabled: !has("failed"), onSelect: () => retry.mutate(id()) },
            { label: "Clear Failed", disabled: !has("failed"), onSelect: () => clear.mutate(id()) },
            { label: "Stop Run", danger: true, divider: true, onSelect: () => stop.mutate(id()) },
          ]}
        />
      </div>
      <ul class="divide-y divide-separator">
        <For each={props.entry.jobs}>{(job) => <JobRow job={job} ctx={props.ctx} nested />}</For>
      </ul>
    </li>
  );
}
