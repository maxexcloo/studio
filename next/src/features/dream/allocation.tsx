import { Gauge } from "lucide";
import { For, Show } from "solid-js";

import { useDreamState, useResetLimit } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Popup } from "../../ui/popup";
import { Progress } from "../../ui/progress";

const KINDS = [
  { kind: "image", label: "Images", on: "images" },
  { kind: "video", label: "Videos", on: "videos" },
] as const;

/** Once a kind reaches its daily limit: how much is used, and Reset Limit unless the administrator's ceiling is reached. */
export function Allocation() {
  const state = useDreamState();
  const reset = useResetLimit();
  const kinds = () =>
    KINDS.filter((k) => state.data.effective[k.on] && state.data[k.kind].limit > 0).map((k) => {
      const q = state.data[k.kind];
      return { ...k, q, hard: q.admitted >= q.ceiling, capped: q.used >= q.limit };
    });
  return (
    <Show when={state.data.effective.enabled && kinds().some((k) => k.capped || k.hard)}>
      <Popup
        title="Daily Dream Allocation"
        placement="bottom-end"
        floating
        trigger={(t) => (
          <button
            {...t}
            type="button"
            aria-label="Dream Allocation"
            title="Daily Dream limit reached"
            class="button button--ghost button--icon-only text-warning"
          >
            <Icon of={Gauge} />
          </button>
        )}
      >
        {() => (
          <div class="min-w-64 space-y-4">
            <For each={kinds()}>
              {(k) => (
                <div class="space-y-1.5">
                  <p class="text-sm">{k.label}</p>
                  <Progress
                    label={`${k.label} Allocation`}
                    value={k.hard ? 100 : Math.min(100, (k.q.used / k.q.limit) * 100)}
                  />
                  <p class="text-xs text-muted tabular-nums">
                    {k.q.used}/{k.q.limit} today
                  </p>
                  <Show when={k.hard}>
                    <p class="text-xs text-muted">Administrator's daily ceiling reached.</p>
                  </Show>
                  <Show when={k.capped && !k.hard}>
                    <div class="flex justify-end">
                      <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={reset.isPending}
                        onClick={() => reset.mutate(k.kind)}
                      >
                        Reset Limit
                      </Button>
                    </div>
                  </Show>
                </div>
              )}
            </For>
          </div>
        )}
      </Popup>
    </Show>
  );
}
