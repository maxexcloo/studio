import { Pause, Play, RotateCw, Square, X } from "lucide";
import { For, Show } from "solid-js";

import {
  useGroupCancelWaiting,
  useGroupClearFailed,
  useGroupRetryFailed,
  useGroupStop,
  usePauseGroup,
} from "../../queries/jobs";
import { useModelName } from "../../queries/models";
import { confirmAction } from "../../ui/dialogs";
import { GroupHeader } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { LinkIcon } from "../../ui/text-link";
import { useOriginThread } from "../viewer/origin";
import { pauseRun } from "./about";
import { Grip, type Drag } from "./drag";
import { runTitle, type Entry } from "./model";
import { JobRow, type RowContext } from "./rows";
import { useSpeedItem } from "./speed";

/** A run of several jobs within its section's box: a quiet row saying what it is, its model and "N of M Done" with its actions, then its jobs. */
export function RunGroup(props: {
  entry: Entry;
  /** How many of its jobs show, as the opening panel mounts rows a few a frame. */
  rows: number;
  ctx: RowContext;
  drag?: Drag;
}) {
  const speed = useSpeedItem();
  const pause = usePauseGroup(),
    stop = useGroupStop(),
    cancelWaiting = useGroupCancelWaiting(),
    retry = useGroupRetryFailed(),
    clear = useGroupClearFailed();
  const id = () => props.entry.group;
  const held = () => props.ctx.held.includes(id());
  // A run opens where it was made: its chat, comparison, Dream project or Iterate trail.
  const originThread = useOriginThread();
  const thread = () => {
    const t = originThread(props.entry.jobs[0]);
    return t?.href.startsWith("/") ? t : undefined;
  };
  const named = useModelName();
  // A run on one model names it here rather than on each of its jobs. What it is cuts off where the
  // line is short; how far along it is always shows.
  const what = () =>
    [runTitle(props.entry), !props.entry.comparison && named(props.entry.jobs[0].model)]
      .filter(Boolean)
      .join(" · ");
  const sideBySide = () =>
    !props.entry.dream &&
    props.entry.jobs.some(
      (j) => (j.status === "running" || j.status === "queued") && !j.speed && j.sideBySide,
    );
  const state = () =>
    [
      `${props.entry.done} of ${props.entry.total} Done`,
      sideBySide() && "Side by Side",
      held() && "Paused",
    ]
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
    <div data-order={props.drag?.at()} class="divide-y divide-separator">
      <GroupHeader
        sub
        title={
          <Show when={thread()} fallback={<span class="flex">{title()}</span>}>
            {(t) => (
              <a
                href={t().href}
                title={t().label}
                onClick={() => props.ctx.close()}
                class="flex items-center hover:underline"
              >
                {title()}
                <LinkIcon />
              </a>
            )}
          </Show>
        }
        action={
          <div class="flex items-center">
            <Show when={props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
            <Show when={!props.entry.dream}>
              <Menu
                label="More"
                trigger={(p) => <MoreButton {...p} size="sm" />}
                items={[
                  {
                    label: held() ? "Resume Run" : "Pause Run",
                    description: pauseRun(held()),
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
                ]}
              />
            </Show>
          </div>
        }
      />
      <For each={props.entry.jobs.slice(0, props.rows)} keyed={(j) => j.id}>
        {(job) => <JobRow job={job()} ctx={props.ctx} run={props.entry} />}
      </For>
    </div>
  );
}
