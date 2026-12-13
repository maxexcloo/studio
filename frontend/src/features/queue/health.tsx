import { useNavigate } from "@solidjs/router";
import { WifiOff } from "lucide";
import { For, Show } from "solid-js";

import { resets } from "../../lib/format";
import { connection } from "../../queries/events";
import { useServices } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";

/** Radiance's services in Studio's order: Images, Videos, Cloud, Text. */
export const KINDS: Record<string, string> = {
  images: "Images",
  videos: "Videos",
  cloud: "Cloud",
  text: "Text",
};
const STATE: Record<string, { label: string; dot: string }> = {
  failed: { label: "Failed", dot: "bg-danger" },
  offline: { label: "Offline", dot: "bg-danger" },
  ready: { label: "Idle", dot: "bg-success" },
  unavailable: { label: "Stopped", dot: "bg-muted" },
};
type Service = NonNullable<ReturnType<typeof useServices>["data"]>[number];
/** The services Studio runs, in order. */
export const running = (services: Service[] = []) =>
  services
    .filter((s) => s.state !== "disabled")
    .sort((a, b) => Object.keys(KINDS).indexOf(a.id) - Object.keys(KINDS).indexOf(b.id));
/** A service's state as a word and a coloured dot. */
export const ServiceState = (props: { service: Service }) => (
  <span class="flex items-center gap-1.5">
    <span class={["size-1.5 rounded-full", STATE[props.service.state]?.dot ?? "bg-muted"]} />
    {props.service.state === "ready" && props.service.loading
      ? "Loading Model"
      : props.service.state === "ready" && props.service.running
        ? "Busy"
        : (STATE[props.service.state]?.label ?? props.service.state)}
  </span>
);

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
              <Icon of={WifiOff} />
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
export function Health(props: { close: () => void }) {
  const services = useServices(),
    me = useMe(),
    navigate = useNavigate();
  const row = "flex min-h-6 items-center justify-between gap-3 whitespace-nowrap tabular-nums";
  const rows = () => (
    <>
      <For each={running(services.data ?? undefined)}>
        {(s) => (
          <span
            class={row}
            title={`${s.running} running · ${s.queued} waiting · ${s.resident} of ${s.models} models loaded`}
          >
            <span class="truncate">{KINDS[s.id] ?? s.id}</span>
            <span class="flex shrink-0 items-center gap-1.5">
              <ServiceState service={s} />
              {s.queued ? ` · ${s.queued} Queued` : ""}
            </span>
          </span>
        )}
      </For>
      <For each={(services.data ?? []).filter((s) => s.usage)}>
        {(s) => (
          <span class={row}>
            <span class="truncate">Cloud Today</span>
            <span class="shrink-0">
              {s.usage!.used} of {s.usage!.limit} · {resets(s.usage!.resetsAt)}
            </span>
          </span>
        )}
      </For>
    </>
  );
  return (
    <div class="w-full text-xs text-muted">
      <Show when={isAdmin(me)} fallback={<div class="flex flex-col">{rows()}</div>}>
        <button
          type="button"
          aria-label="Open Workers"
          onClick={() => (props.close(), navigate("/settings/workers"))}
          class="flex w-full flex-col rounded-sm text-left hover:text-foreground"
        >
          {rows()}
        </button>
      </Show>
    </div>
  );
}
