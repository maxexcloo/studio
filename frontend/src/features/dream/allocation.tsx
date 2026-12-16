import { For, Show } from "solid-js";

import {
  useDreamCount,
  useDreamState,
  useResetLimit,
  useSaveDreamSettings,
  type DreamKind,
} from "../../queries/dream";
import { Button } from "../../ui/button";
import { Progress } from "../../ui/progress";
import { Sheet } from "../../ui/sheet";
import { SwitchRow } from "../../ui/switch";
import { setStatusOpen, statusOpen } from "./state";

const KINDS = [
  { kind: "image", label: "Images", on: "images" },
  { kind: "video", label: "Videos", on: "videos" },
] as const;

const STATUS: Record<string, string> = {
  exploring: "Exploring",
  learning: "Making something",
  offline: "Waiting for models",
  quota_reached: "Limit reached",
  waiting: "Waiting for the queue",
};

/** Lifts today's limit for one kind. */
export function ResetLimit(props: { kind: DreamKind }) {
  const reset = useResetLimit();
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={reset.isPending}
      onClick={() => reset.mutate(props.kind)}
    >
      Reset Limit
    </Button>
  );
}

/** What Dream is doing, how much of each kind's daily limit is used and how many cards are ready, and Reset Limit unless the administrator's ceiling is reached. */
export function DreamStatus() {
  const state = useDreamState();
  const count = useDreamCount();
  const save = useSaveDreamSettings();
  const status = () =>
    state.data.paused ? "Paused" : (STATUS[state.data.status] ?? STATUS.waiting);
  const kinds = () =>
    KINDS.filter(
      (k) =>
        state.data.effective[k.on] &&
        (state.data[k.kind].limit > 0 || state.data[k.kind].unlimited),
    ).map((k) => {
      const q = state.data[k.kind];
      return {
        ...k,
        q,
        hard: !q.unlimited && q.admitted >= q.ceiling,
        capped: !q.unlimited && q.used >= q.limit,
      };
    });
  return (
    <Sheet open={statusOpen()} onOpenChange={setStatusOpen} title="Dream Status" placement="right">
      <div class="space-y-5">
        <p class="text-sm text-muted">{status()}</p>
        <SwitchRow
          label="No Daily Limit"
          hint="Keep making cards past the daily limits."
          checked={state.data.settings.noDailyLimit}
          onChange={(noDailyLimit) => save.mutate({ noDailyLimit })}
        />
        <For each={kinds()}>
          {(k) => (
            <div class="space-y-2">
              <div class="flex items-baseline gap-2 text-sm">
                <span class="flex-1 font-medium">{k.label}</span>
                <span class="text-muted tabular-nums">
                  {k.q.unlimited ? `${k.q.used} today` : `${k.q.used} of ${k.q.limit} today`}
                </span>
              </div>
              <Show when={!k.q.unlimited}>
                <Progress
                  label={`${k.label} Allocation`}
                  value={k.hard ? 100 : Math.min(100, (k.q.used / k.q.limit) * 100)}
                />
              </Show>
              <p class="text-xs text-muted tabular-nums">
                {count.data[k.kind].ready} ready
                <Show when={count.data[k.kind].failed}>
                  {(n) => <span class="text-danger"> · {n()} failed</span>}
                </Show>
              </p>
              <Show when={count.data[k.kind].failed ? count.data[k.kind].error : ""}>
                {(error) => (
                  <p class="line-clamp-2 text-xs break-words text-muted" title={error()}>
                    {error()}
                  </p>
                )}
              </Show>
              <Show when={k.hard}>
                <p class="text-xs text-muted">Administrator's daily ceiling reached.</p>
              </Show>
              <Show when={k.capped && !k.hard}>
                <div class="flex justify-end">
                  <ResetLimit kind={k.kind} />
                </div>
              </Show>
            </div>
          )}
        </For>
      </div>
    </Sheet>
  );
}
