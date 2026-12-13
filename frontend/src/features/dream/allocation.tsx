import { For, Show } from "solid-js";

import { useDreamCount, useDreamState, useResetLimit, type DreamKind } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Progress } from "../../ui/progress";
import { Sheet } from "../../ui/sheet";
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
  const status = () =>
    !state.data.settings.enabled
      ? "Off"
      : state.data.paused
        ? "Paused"
        : (STATUS[state.data.status] ?? STATUS.waiting);
  const kinds = () =>
    KINDS.filter((k) => state.data.effective[k.on] && state.data[k.kind].limit > 0).map((k) => {
      const q = state.data[k.kind];
      return {
        ...k,
        q,
        hard: q.admitted >= q.ceiling,
        capped: q.used >= q.limit,
      };
    });
  return (
    <Sheet open={statusOpen()} onOpenChange={setStatusOpen} title="Dream Status" placement="right">
      <div class="space-y-4">
        <p class="text-sm">{status()}</p>
        <For each={kinds()}>
          {(k) => (
            <div class="space-y-1.5">
              <p class="text-sm">{k.label}</p>
              <Progress
                label={`${k.label} Allocation`}
                value={k.hard ? 100 : Math.min(100, (k.q.used / k.q.limit) * 100)}
              />
              <p class="text-xs text-muted tabular-nums">
                {k.q.used}/{k.q.limit} today · {count.data[k.kind].ready} ready
              </p>
              <Show when={count.data[k.kind].failed}>
                <p class="text-xs text-danger">
                  {count.data[k.kind].failed} failed.
                  {count.data[k.kind].error ? ` Latest error: ${count.data[k.kind].error}` : ""}
                </p>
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
