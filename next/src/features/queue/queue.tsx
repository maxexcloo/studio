import { ListOrdered } from "lucide";
import { Errored, lazy, Loading, Show } from "solid-js";

import { connection } from "../../queries/events";
import { useQueueJobs, useQueueState } from "../../queries/jobs";
import { useServices } from "../../queries/models";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Popup } from "../../ui/popup";
import { summary, UNHEALTHY } from "./model";

const QueuePanel = lazy(() => import("./panel"));
const Actions = lazy(() => import("./panel").then((m) => ({ default: m.Actions })));
const Health = lazy(() => import("./health").then((m) => ({ default: m.Health })));

const RING = 2 * Math.PI * 17;

/** The queue button: count badge, a progress ring while a job runs, a failure mark, and health when idle. */
function Glyph() {
  const jobs = useQueueJobs(),
    services = useServices();
  const list = () => jobs.data ?? [];
  const running = () => list().find((j) => j.status === "running");
  const active = () => list().filter((j) => j.status !== "failed").length;
  const unwell = () => !active() && (services.data ?? []).some((s) => UNHEALTHY.includes(s.state));
  return (
    <>
      <Show when={running()}>
        {(job) => (
          <svg
            viewBox="0 0 40 40"
            class="pointer-events-none absolute inset-0 m-auto size-10 -rotate-90 text-brand md:size-9"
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
        class={["size-5", { "text-danger": unwell(), "text-muted": connection() !== "live" }]}
      />
      <Show when={active()}>
        <span class="absolute top-0 right-0 min-w-4 rounded-full bg-foreground px-1 text-xs leading-4 font-semibold text-background tabular-nums">
          {active()}
        </span>
      </Show>
      <Show when={list().some((j) => j.status === "failed")}>
        <span class="absolute top-1 left-1 size-2 rounded-full bg-danger ring-2 ring-background" />
      </Show>
    </>
  );
}

/** The queue: a popover on desktop and a sheet on phones, titled with its size. */
export function Queue() {
  const jobs = useQueueJobs(),
    state = useQueueState();
  // Status reads don't wait for data, so the title and tooltip never hold up the top bar.
  const list = () => (jobs.isSuccess ? jobs.data : []);
  const count = () => list().length;
  return (
    <Popup
      title={
        count() ? `Queue · ${summary(state.isSuccess ? state.data : undefined, list())}` : "Queue"
      }
      actions={
        <Loading fallback={null}>
          <Errored fallback={null}>
            <Actions />
          </Errored>
        </Loading>
      }
      placement="bottom-end"
      class="w-[26rem]"
      trigger={(p) => (
        <button
          {...p}
          type="button"
          aria-label="Queue"
          title={summary(state.isSuccess ? state.data : undefined, list())}
          class="button button--ghost button--md button--icon-only relative"
        >
          <Errored fallback={<Icon of={ListOrdered} class="size-5" />}>
            <Loading fallback={<Icon of={ListOrdered} class="size-5" />}>
              <Glyph />
            </Loading>
          </Errored>
        </button>
      )}
      footer={(close) => (
        <Guard compact what="the services">
          <Health close={close} />
        </Guard>
      )}
    >
      {(close) => (
        <Loading fallback={<LoadingState compact label="Loading Queue" />}>
          <Guard what="the queue">
            <QueuePanel close={close} />
          </Guard>
        </Loading>
      )}
    </Popup>
  );
}
