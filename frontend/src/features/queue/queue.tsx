import { ListOrdered } from "lucide";
import { Errored, lazy, Loading, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { connection } from "../../queries/events";
import { useQueueJobs, useQueueState } from "../../queries/jobs";
import { useServices } from "../../queries/models";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Popup } from "../../ui/popup";
import { setWantedJob, stale, summary, UNHEALTHY } from "./model";

const QueuePanel = lazy(() => import("./panel"));
const Actions = lazy(() => import("./panel").then((m) => ({ default: m.Actions })));
const Health = lazy(() => import("./health").then((m) => ({ default: m.Health })));
/** Reads the queue's parts ahead, so its first open mounts in the press rather than a task later. */
export const preloadQueue = () =>
  [QueuePanel, Actions, Health].forEach((part) => void part.preload());

const RING = 2 * Math.PI * 17;

/** The queue button: an orange dot while busy, a red count once a job fails, a progress ring while one runs, and health when idle. */
function Glyph() {
  const jobs = useQueueJobs(),
    services = useServices();
  const list = () => (jobs.data ?? []).filter((j) => !stale(j));
  const running = () => list().find((j) => j.status === "running");
  const failed = () => list().filter((j) => j.status === "failed").length;
  const active = () => list().length - failed();
  const unwell = () => !active() && (services.data ?? []).some((s) => UNHEALTHY.includes(s.state));
  return (
    <>
      <Show when={running()}>
        {(job) => (
          <svg
            viewBox="0 0 40 40"
            class="pointer-events-none absolute inset-0 m-auto size-8 -rotate-90 text-brand"
            aria-hidden="true"
          >
            <circle
              cx="20"
              cy="20"
              r="17"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              opacity="0.2"
            />
            <circle
              cx="20"
              cy="20"
              r="17"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-dasharray={String(RING)}
              stroke-dashoffset={String(RING * (1 - job().progress / 100))}
              class="transition-[stroke-dashoffset] duration-500 ease-linear"
            />
          </svg>
        )}
      </Show>
      <Icon
        of={ListOrdered}
        class={["size-5", { "text-danger": unwell(), "opacity-50": connection() !== "live" }]}
      />
      <Show
        when={failed()}
        fallback={
          <Show when={active()}>
            <span
              aria-hidden="true"
              class="pointer-events-none absolute top-[calc(50%-0.75rem)] right-[calc(50%-0.75rem)] size-2 rounded-full bg-brand ring-2 ring-background"
            />
          </Show>
        }
      >
        {(n) => <CountBadge count={n()} danger />}
      </Show>
    </>
  );
}

/** Opens the queue as its header button does, with a job's row in view. */
export function openQueue(job: number) {
  setWantedJob(job);
  document.querySelector<HTMLElement>("[data-queue]")?.click();
  // The rows fill in a few a frame, so this waits a bounded number of frames for the job's.
  let frames = 60;
  const find = () => {
    const row = document.querySelector(`[data-queue-job="${job}"]`);
    if (row) row.scrollIntoView({ block: "nearest" });
    else if (frames--) requestAnimationFrame(find);
  };
  requestAnimationFrame(find);
}

/** The queue: a popover on desktop and a sheet on phones; its sections carry the counts. */
export function Queue(props: { class: string }) {
  const jobs = useQueueJobs(),
    state = useQueueState();
  // Status reads don't wait for data, so the tooltip never holds up the top bar.
  const list = () => (jobs.isSuccess ? jobs.data : []);
  return (
    <Popup
      title="Queue"
      actions={
        <Loading fallback={null}>
          <Errored fallback={null}>
            <Actions />
          </Errored>
        </Loading>
      }
      placement="bottom-end"
      class="w-112"
      trigger={(p) => (
        <Button
          {...p}
          variant="ghost"
          label="Queue"
          data-queue
          title={summary(state.isSuccess ? state.data : undefined, list())}
          class={props.class}
        >
          <Errored fallback={<Icon of={ListOrdered} class="size-5" />}>
            <Loading fallback={<Icon of={ListOrdered} class="size-5" />}>
              <Glyph />
            </Loading>
          </Errored>
        </Button>
      )}
      footer={(close) => (
        <Guard compact what="the services">
          <Health close={close} />
        </Guard>
      )}
    >
      {(close) => (
        // On phones the sheet opens at least half the screen tall, with its empty state centred.
        <div class={["flex flex-col", { "min-h-[45dvh]": !desktop() }]}>
          <Loading fallback={<LoadingState compact label="Loading Queue" />}>
            <Guard what="the queue">
              <QueuePanel close={close} />
            </Guard>
          </Loading>
        </div>
      )}
    </Popup>
  );
}
