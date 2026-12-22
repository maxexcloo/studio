import { CircleX, Ellipsis, Pause, Play, RotateCw, Square, X } from "lucide";
import { For, Show } from "solid-js";

import {
  useGroupCancelWaiting,
  useGroupClearFailed,
  useGroupRetryFailed,
  useGroupStop,
  usePauseGroup,
} from "../../queries/jobs";
import { useModelName } from "../../queries/models";
import { Button } from "../../ui/button";
import { confirmAction } from "../../ui/dialogs";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Grip, type Drag } from "./drag";
import { runTitle, type Entry } from "./model";
import { JobRow, type RowContext } from "./rows";

/** A run of several jobs: a heading saying what it is, its model and "N of M Done" with its actions, then its jobs. */
export function RunGroup(props: {
  entry: Entry;
  /** How many of its jobs show, as the opening panel mounts rows a few a frame. */
  rows: number;
  ctx: RowContext;
  drag?: Drag;
}) {
  const pause = usePauseGroup(),
    stop = useGroupStop(),
    cancelWaiting = useGroupCancelWaiting(),
    retry = useGroupRetryFailed(),
    clear = useGroupClearFailed();
  const id = () => props.entry.group;
  const held = () => props.ctx.held.includes(id());
  // A chat's run opens its chat.
  const chat = () => props.entry.jobs[0].origin === "chat" && props.entry.jobs[0].originRef;
  const named = useModelName();
  // A run on one model names it here rather than on each of its jobs. What it is cuts off where the
  // line is short; how far along it is always shows.
  const what = () =>
    [runTitle(props.entry), !props.entry.comparison && named(props.entry.jobs[0].model)]
      .filter(Boolean)
      .join(" · ");
  const state = () =>
    [`${props.entry.done} of ${props.entry.total} Done`, held() && "Paused"]
      .filter(Boolean)
      .join(" · ");
  const title = () => (
    <>
      <span class="truncate">{what()}</span>
      <span class="shrink-0 whitespace-pre"> · {state()}</span>
    </>
  );
  const has = (status: string) => props.entry.jobs.some((j) => j.status === status);
  return (
    <div data-order={props.drag?.at()}>
      <Group
        title={
          <Show when={chat()} fallback={<span class="flex">{title()}</span>}>
            {(ref) => (
              <a
                href={`/chat/${ref()}`}
                onClick={() => props.ctx.close()}
                class="flex hover:underline"
              >
                {title()}
              </a>
            )}
          </Show>
        }
        menu={
          <div class="flex items-center">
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
                    description: held()
                      ? "Starts this run's waiting work again."
                      : "Holds this run's waiting work back.",
                    icon: <Icon of={held() ? Play : Pause} />,
                    onSelect: () => pause.mutate({ group: id(), paused: !held() }),
                  },
                  {
                    label: "Clear Failed",
                    description: "Removes this run's failed generations.",
                    icon: <Icon of={X} />,
                    divider: true,
                    disabled: !has("failed"),
                    onSelect: () => clear.mutate(id()),
                  },
                  {
                    label: "Retry Failed",
                    description: "Queues this run's failed generations again.",
                    icon: <Icon of={RotateCw} />,
                    disabled: !props.entry.jobs.some((j) => j.status === "failed" && j.retryable),
                    onSelect: () => retry.mutate(id()),
                  },
                  {
                    label: "Cancel Waiting",
                    description: "Cancels what hasn't started; running work carries on.",
                    icon: <Icon of={CircleX} />,
                    danger: true,
                    divider: true,
                    disabled: !has("queued"),
                    onSelect: () =>
                      confirmAction({
                        title: "Cancel Waiting",
                        action: "Cancel Waiting",
                        body: "This run's waiting generations won't start. What's running carries on.",
                        danger: true,
                        run: () => cancelWaiting.mutate(id()),
                      }),
                  },
                  {
                    label: "Stop Run",
                    description: "Cancels the run's waiting and running work.",
                    icon: <Icon of={Square} />,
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
                ]}
              />
            </Show>
          </div>
        }
      >
        <For each={props.entry.jobs.slice(0, props.rows)} keyed={(j) => j.id}>
          {(job) => <JobRow job={job()} ctx={props.ctx} run={props.entry} />}
        </For>
      </Group>
    </div>
  );
}
