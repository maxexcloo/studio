import { Ellipsis, ListOrdered, Pause, Play } from "lucide";
import { createMemo, For, Loading, Show } from "solid-js";

import { connection } from "../../queries/events";
import {
  useClearFailed,
  usePauseQueue,
  useQueueJobs,
  useQueueState,
  useRetryFailed,
  useStopAll,
} from "../../queries/jobs";
import { useServices } from "../../queries/models";
import { useAppSettings, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty, Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Popup } from "../../ui/popup";
import { GroupRow } from "./group";
import { Connection, Health, UNHEALTHY } from "./health";
import { entries, summary } from "./model";
import { JobRow, type RowContext } from "./rows";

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

function Jobs(props: { close: () => void }) {
  const jobs = useQueueJobs(),
    settings = useAppSettings(),
    state = useQueueState();
  const value = <T,>(key: string, fallback: T) =>
    (settings.data?.find((s) => s.key === key)?.value as T) ?? fallback;
  const ctx = (): RowContext => ({
    retry: {
      enabled: value("generation.retryFailed", true),
      delay: value("generation.retryDelay", 30),
    },
    held: state.data?.heldGroups ?? [],
    close: props.close,
  });
  const rows = createMemo(() => entries(jobs.data ?? []));
  return (
    <>
      <Connection />
      <Show when={rows().length} fallback={<Empty class="py-8">The queue is empty.</Empty>}>
        <ul class="-mt-2 divide-y divide-separator">
          <For each={rows()}>
            {(e) =>
              e.total > 1 ? (
                <GroupRow entry={e} ctx={ctx()} />
              ) : (
                <JobRow job={e.jobs[0]} ctx={ctx()} />
              )
            }
          </For>
        </ul>
      </Show>
    </>
  );
}

/** Pause or Resume (admins), then Retry Failed, Clear Failed and Stop All. */
function Actions() {
  const me = useMe(),
    state = useQueueState(),
    jobs = useQueueJobs();
  const pause = usePauseQueue(),
    retry = useRetryFailed(),
    clear = useClearFailed(),
    stop = useStopAll();
  const failed = () => (jobs.data ?? []).some((j) => j.status === "failed");
  return (
    <div class="flex items-center gap-1">
      <Show when={me.data?.role === "administrator"}>
        <Button size="sm" variant="ghost" onClick={() => pause.mutate(!state.data?.paused)}>
          <Icon of={state.data?.paused ? Play : Pause} />
          {state.data?.paused ? "Resume" : "Pause"}
        </Button>
      </Show>
      <Menu
        label="Queue Actions"
        trigger={(p) => (
          <button
            {...p}
            type="button"
            aria-label="Queue Actions"
            class="button button--ghost button--sm button--icon-only"
          >
            <Icon of={Ellipsis} class="size-4" />
          </button>
        )}
        items={[
          { label: "Retry Failed", disabled: !failed(), onSelect: () => retry.mutate(undefined) },
          { label: "Clear Failed", disabled: !failed(), onSelect: () => clear.mutate(undefined) },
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

/** The queue: a popover on desktop and a sheet on phones, titled with its size. */
export function Queue() {
  const jobs = useQueueJobs(),
    state = useQueueState();
  // Status reads don't wait for data, so the title and tooltip never hold up the top bar.
  const list = () => (jobs.isSuccess ? jobs.data : []);
  const count = () => list().length;
  return (
    <Popup
      title={`Queue · ${count()} ${count() === 1 ? "Item" : "Items"}`}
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
          <Loading fallback={<Icon of={ListOrdered} class="size-5" />}>
            <Glyph />
          </Loading>
        </button>
      )}
      footer={<Health />}
    >
      {(close) => (
        <Loading
          fallback={
            <p class="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner />
              Loading the queue…
            </p>
          }
        >
          <div class="-mt-1 mb-1 flex items-center justify-between gap-2">
            <p class="truncate text-xs text-muted">{summary(state.data, jobs.data ?? [])}</p>
            <Actions />
          </div>
          <Jobs close={close} />
        </Loading>
      )}
    </Popup>
  );
}
