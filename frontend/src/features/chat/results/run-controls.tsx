import { ListOrdered, Pause, Play, RotateCw, Square, X } from "lucide";
import { createMemo, Show } from "solid-js";

import type { StoreJob } from "../../../api/types.gen";
import { queries } from "../../../data/cache/queries";
import { shared } from "../../../queries/client/client";
import { useObserved } from "../../../queries/client/observed";
import { same } from "../../../queries/jobs/job-batch";
import {
  useCancel,
  useGroupCancelWaiting,
  useGroupClearFailed,
  useGroupRetryFailed,
  useGroupStop,
  usePauseGroup,
  useRetry,
} from "../../../queries/jobs/jobs";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { Menu } from "../../../ui/menus/menu";
import { openActivity } from "../../activity/activity";
import { isHeld } from "../../activity/model";
import { byRun, cardWork } from "./runs";

/** The queue's jobs and what of it is paused, read once for every card. */
const queue = shared(() => {
  const jobs = useObserved(() => queries.queueJobs());
  const state = useObserved(() => queries.queue());
  const listed = createMemo<StoreJob[]>(() => (jobs.isSuccess ? jobs.data : []), { equals: same });
  const held = createMemo(() => (state.isSuccess ? state.data : undefined));
  return { listed, held };
});

/** Whether a job waits because it, its run or the whole queue is paused. */
export function usePaused(job: () => StoreJob) {
  const { held } = queue();
  return () =>
    job().status === "queued" && (!!held()?.paused || !!held()?.held || isHeld(job(), held()));
}

/** Whether a card has work these controls act on. */
export const hasWork = (jobs: (StoreJob | undefined)[]) =>
  jobs.some((j) => j?.status === "queued" || j?.status === "running" || j?.status === "failed");

/**
 * A card's run in Activity's own words, as icons A–Z with Stop last: Clear and Retry for what failed,
 * Pause while some of it waits, Show in Activity, and Stop, which offers what waits alone while the
 * rest runs. They act on the card's jobs alone, but a pause holds its whole run, which is one model's.
 */
export function RunControls(props: { jobs: (StoreJob | undefined)[] }) {
  const pause = usePauseGroup(),
    stop = useGroupStop(),
    stopWaiting = useGroupCancelWaiting(),
    retryRun = useGroupRetryFailed(),
    clearRun = useGroupClearFailed(),
    cancel = useCancel(),
    retry = useRetry();
  const { listed, held } = queue();
  const work = createMemo(() => cardWork(props.jobs, listed()), {
    equals: (a, b) =>
      same(a.waiting, b.waiting) && same(a.running, b.running) && same(a.failed, b.failed),
  });
  const live = () => [...work().waiting, ...work().running];
  const retryable = () => work().failed.filter((job) => job.retryable);
  const shown = () => live()[0] ?? work().failed[0];
  const paused = () => work().waiting.some((job) => isHeld(job, held()));
  const setPaused = (on: boolean) => {
    const runs = new Set(work().waiting.map((job) => job.groupId));
    runs.forEach((group) => pause.mutate({ group, paused: on }));
  };
  const act = (
    jobs: StoreJob[],
    reaches: string[],
    run: (id: number) => unknown,
    one: (id: number) => unknown,
  ) => {
    const by = byRun(jobs, listed(), reaches);
    by.runs.forEach((id) => void run(id));
    by.jobs.forEach((job) => void one(job.id));
  };
  // Stopping a failed job clears it, as its row in Activity does.
  const clear = () => act(work().failed, ["failed"], clearRun.mutate, cancel.mutate);
  const stopAll = () => act(live(), ["queued", "running"], stop.mutate, cancel.mutate);
  const square = () => <Icon of={Square} class="fill-current" />;
  const button = { variant: "ghost", size: "sm", tone: "muted" } as const;
  return (
    <Show when={shown()}>
      {(job) => (
        <div role="toolbar" aria-label="Run Actions" class="-mr-2 ml-auto flex">
          <Show when={work().failed.length}>
            <Button {...button} label="Clear Failed" onClick={clear}>
              <Icon of={X} />
            </Button>
          </Show>
          <Show when={work().waiting.length}>
            <Button
              {...button}
              label={paused() ? "Resume" : "Pause"}
              onClick={() => setPaused(!paused())}
            >
              <Icon of={paused() ? Play : Pause} class="fill-current" />
            </Button>
          </Show>
          <Show when={retryable().length}>
            <Button
              {...button}
              label="Retry Failed"
              onClick={() => act(retryable(), ["failed"], retryRun.mutate, retry.mutate)}
            >
              <Icon of={RotateCw} />
            </Button>
          </Show>
          <Button {...button} label="Show in Activity" onClick={() => openActivity(job().id)}>
            <Icon of={ListOrdered} />
          </Button>
          <Show when={live().length}>
            <Show
              when={work().waiting.length && work().running.length}
              fallback={
                <Button {...button} label="Stop" onClick={stopAll}>
                  {square()}
                </Button>
              }
            >
              <Menu
                label="Stop"
                placement="bottom-end"
                items={[
                  {
                    label: "Stop All",
                    icon: square(),
                    danger: true,
                    onSelect: stopAll,
                  },
                  {
                    label: "Stop Waiting",
                    description: "Stops what hasn't started.",
                    icon: square(),
                    danger: true,
                    onSelect: () =>
                      act(work().waiting, ["queued"], stopWaiting.mutate, cancel.mutate),
                  },
                ]}
                trigger={(t) => (
                  <Button {...t} {...button} label="Stop">
                    {square()}
                  </Button>
                )}
              />
            </Show>
          </Show>
        </div>
      )}
    </Show>
  );
}
