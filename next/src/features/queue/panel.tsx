import { Ellipsis, Pause, Play } from "lucide";
import { createMemo, For, Show } from "solid-js";

import {
  useClearFailed,
  usePauseQueue,
  useQueueJobs,
  useQueueState,
  useRetryFailed,
  useStopAll,
} from "../../queries/jobs";
import { useAppSettings, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { GroupRow } from "./group";
import { Connection } from "./health";
import { entries, summary } from "./model";
import { JobRow, type RowContext } from "./rows";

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

/** The queue's popover body: the summary, its actions and every job. */
export default function QueuePanel(props: { close: () => void }) {
  const jobs = useQueueJobs(),
    state = useQueueState();
  return (
    <>
      <div class="-mt-1 mb-1 flex items-center justify-between gap-2">
        <p class="truncate text-xs text-muted">{summary(state.data, jobs.data ?? [])}</p>
        <Actions />
      </div>
      <Jobs close={props.close} />
    </>
  );
}
