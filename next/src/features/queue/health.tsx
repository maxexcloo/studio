import { WifiOff } from "lucide";
import { For, Show } from "solid-js";

import { connection } from "../../queries/events";
import { useServices } from "../../queries/models";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";

const KINDS: Record<string, string> = {
  image: "Images",
  video: "Videos",
  cloud: "Cloud",
  text: "Text",
};
const STATE: Record<string, { label: string; dot: string }> = {
  failed: { label: "Failed", dot: "bg-danger" },
  offline: { label: "Offline", dot: "bg-danger" },
  ready: { label: "Idle", dot: "bg-success" },
  unavailable: { label: "Stopped", dot: "bg-muted" },
};
/** Whether any of Radiance's services needs attention; the queue button shows it when idle. */
export const UNHEALTHY = ["failed", "offline"];

/** "Reconnecting…" or "Offline" while the event stream is down, so a frozen queue reads as such. */
export function Connection() {
  return (
    <Show when={connection() !== "live"}>
      <p
        role="status"
        class="mb-2 flex items-center gap-2 rounded-md bg-default px-3 py-2 text-xs text-muted"
      >
        <Show
          when={connection() === "reconnecting"}
          fallback={
            <>
              <Icon of={WifiOff} class="size-4" />
              Offline. The queue updates once you're back online.
            </>
          }
        >
          <Spinner />
          Reconnecting…
        </Show>
      </p>
    </Show>
  );
}

/** Per-kind health, and the cloud's daily usage with its reset time. */
export function Health() {
  const services = useServices();
  const resets = (iso: string) => {
    const h = Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 3_600_000));
    return `Resets in ${h} h`;
  };
  return (
    <div class="w-full space-y-1.5 text-xs text-muted">
      <div class="flex flex-wrap gap-x-4 gap-y-1">
        <For each={(services.data ?? []).filter((s) => s.state !== "disabled")}>
          {(s) => (
            <span
              class="flex items-center gap-1.5"
              title={`${s.running} running · ${s.queued} waiting · ${s.resident} of ${s.models} models loaded`}
            >
              <span class={["size-1.5 rounded-full", STATE[s.state]?.dot ?? "bg-muted"]} />
              {KINDS[s.id] ?? s.id}{" "}
              {s.state === "ready" && s.running ? "Busy" : (STATE[s.state]?.label ?? s.state)}
              {s.queued ? ` · ${s.queued} Queued` : ""}
            </span>
          )}
        </For>
      </div>
      <For each={(services.data ?? []).filter((s) => s.usage)}>
        {(s) => (
          <p class="tabular-nums">
            Cloud {s.usage!.used} of {s.usage!.limit} Today · {resets(s.usage!.resetsAt)}
          </p>
        )}
      </For>
    </div>
  );
}
