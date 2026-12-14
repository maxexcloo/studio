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
  configured: { label: "Idle", dot: "bg-success" },
  disabled: { label: "Off", dot: "bg-muted" },
  failed: { label: "Failed", dot: "bg-danger" },
  offline: { label: "Offline", dot: "bg-danger" },
  ready: { label: "Idle", dot: "bg-success" },
  unavailable: { label: "Stopped", dot: "bg-muted" },
};
type Service = NonNullable<ReturnType<typeof useServices>["data"]>[number];
const ordered = (services: Service[] = []) =>
  [...services].sort((a, b) => Object.keys(KINDS).indexOf(a.id) - Object.keys(KINDS).indexOf(b.id));
/** The services Studio runs, in order. */
export const running = (services: Service[] = []) =>
  ordered(services).filter((s) => s.state !== "disabled");
const Dot = (props: { service: Service }) => (
  <span
    class={[
      "size-1.5 shrink-0 rounded-full",
      props.service.paused ? "bg-warning" : (STATE[props.service.state]?.dot ?? "bg-muted"),
    ]}
  />
);
const stateLabel = (s: Service) => {
  const serving = s.state === "ready" || s.state === "configured";
  return s.paused
    ? "Paused"
    : serving && s.loading
      ? "Loading Model"
      : serving && s.running
        ? "Busy"
        : (STATE[s.state]?.label ?? s.state);
};
/** A service's state as a word and a coloured dot. */
export const ServiceState = (props: { service: Service }) => (
  <span class="flex items-center gap-1.5">
    <Dot service={props.service} />
    {stateLabel(props.service)}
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
  const rows = () => (
    <For each={ordered(services.data ?? undefined)}>
      {(s) => (
        <span
          class="flex min-h-5 items-center gap-2 whitespace-nowrap tabular-nums"
          title={`${s.running} running · ${s.queued} waiting · ${s.resident} of ${s.models} models loaded`}
        >
          <Dot service={s} />
          <span class="flex-1 truncate">{KINDS[s.id] ?? s.id}</span>
          <span class="shrink-0">
            {[
              stateLabel(s),
              s.queued && `${s.queued} Queued`,
              s.usage && `${s.usage.used} of ${s.usage.limit} Today · ${resets(s.usage.resetsAt)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
      )}
    </For>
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
