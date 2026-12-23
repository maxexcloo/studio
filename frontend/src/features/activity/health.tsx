import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Pause, WifiOff } from "lucide";
import { For, Show } from "solid-js";

import { resets } from "../../lib/format";
import { connection } from "../../queries/events";
import { usePauseQueue, useQueueState } from "../../queries/jobs";
import { useServices } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";

/** Radiance's services in Studio's order, two to a row in Activity: Images and Videos, then Cloud and Chat. */
export const KINDS: Record<string, string> = {
  images: "Images",
  videos: "Videos",
  cloud: "Cloud",
  text: "Chat",
};
const STATE: Record<string, { label: string; dot: string }> = {
  configured: { label: "Idle", dot: "bg-success" },
  failed: { label: "Failed", dot: "bg-danger" },
  offline: { label: "Offline", dot: "bg-danger" },
  ready: { label: "Idle", dot: "bg-success" },
  unavailable: { label: "Stopped", dot: "bg-muted" },
};
type Service = NonNullable<ReturnType<typeof useServices>["data"]>[number];
// Services Studio doesn't know go last.
const rank = (id: string) => {
  const i = Object.keys(KINDS).indexOf(id);
  return i < 0 ? Infinity : i;
};
const ordered = (services: Service[] = []) =>
  [...services].sort((a, b) => rank(a.id) - rank(b.id) || 0);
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
    : // Work waiting its turn is work in hand, though nothing of this account's runs yet.
      serving && (s.running || s.queued)
      ? "Busy"
      : serving && s.loading
        ? "Loading"
        : (STATE[s.state]?.label ?? s.state);
};
/** A service's state as a word and a coloured dot. */
export const ServiceState = (props: { service: Service }) => (
  <span class="flex items-center gap-1.5">
    <Dot service={props.service} />
    {stateLabel(props.service)}
  </span>
);

const Notice = (props: { children: JSX.Element; action?: JSX.Element }) => (
  <div
    role="status"
    class="mb-2 flex min-h-8 items-center gap-2 rounded-md bg-default px-3 py-1 text-xs text-muted"
  >
    <span class="flex flex-1 items-center gap-2">{props.children}</span>
    {props.action}
  </div>
);

/**
 * Why the queue may not move: the event stream down (so a frozen queue reads as such), your queue
 * paused or an administrator's hold on everyone's, which links an administrator to its home.
 */
export function Notices(props: { close: () => void }) {
  const state = useQueueState(),
    pause = usePauseQueue(),
    me = useMe(),
    navigate = useNavigate();
  return (
    <>
      <Show when={connection() !== "live"}>
        <Notice>
          <Show
            when={connection() === "reconnecting"}
            fallback={
              <>
                <Icon of={WifiOff} />
                Offline. Activity updates when you reconnect.
              </>
            }
          >
            <Spinner />
            Reconnecting…
          </Show>
        </Notice>
      </Show>
      <Show when={state.data?.paused}>
        <Notice
          action={
            <Button size="sm" variant="ghost" onClick={() => pause.mutate(false)}>
              Resume
            </Button>
          }
        >
          <Icon of={Pause} class="fill-current" />
          Paused. Resume to start waiting work.
        </Notice>
      </Show>
      <Show when={state.data?.held}>
        <Notice
          action={
            <Show when={isAdmin(me)}>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => (props.close(), navigate("/administration/workers"))}
              >
                Open Workers
              </Button>
            </Show>
          }
        >
          <Icon of={Pause} class="fill-current" />
          Paused by an admin.
        </Notice>
      </Show>
    </>
  );
}

/**
 * The daily usage of cloud work agents start (Chat, MCP, Dream) once it nears its limit; until then
 * it says nothing worth the space. What a person starts is uncounted.
 */
const usage = (u: Service["usage"]) =>
  !u || u.used < u.limit * 0.8
    ? ""
    : u.used >= u.limit
      ? `Agents' Limit Reached · ${resets(u.resetsAt)}`
      : `Agents ${u.used} of ${u.limit} Today`;

/**
 * Each service's state for administrators, or a single plain status line for everyday accounts so
 * fleet worker lanes stay out of everyday views.
 */
export function Health(props: { close: () => void }) {
  const services = useServices(),
    me = useMe(),
    navigate = useNavigate();
  const active = () => running(services.data ?? undefined);
  const overall = () => {
    const list = active();
    if (!list.length) return { label: "Ready", dot: "bg-success", note: "" };
    const bad = list.some((s) => s.state === "failed" || s.state === "offline");
    const busy = list.some((s) => s.running > 0);
    const loading = list.some((s) => s.loading > 0);
    const paused = list.every((s) => s.paused);
    const note = list.map((s) => usage(s.usage)).find(Boolean) ?? "";
    if (bad) return { label: "Unavailable", dot: "bg-danger", note };
    if (paused) return { label: "Paused", dot: "bg-warning", note };
    if (busy) return { label: "Busy", dot: "bg-success", note };
    if (loading) return { label: "Loading", dot: "bg-success", note };
    return { label: "Ready", dot: "bg-success", note };
  };
  const rows = () => (
    <For each={active()}>
      {(s) => (
        <span
          class="flex min-w-0 items-center gap-1.5 tabular-nums"
          title={`${s.running} running · ${s.queued} waiting · ${s.resident} of ${s.models} models loaded`}
        >
          <Dot service={s} />
          <span class="truncate">
            <span class="text-foreground">{KINDS[s.id] ?? s.id}</span>
            {[stateLabel(s), s.queued && `${s.queued} Waiting`, usage(s.usage)]
              .filter((part) => part && part !== "Idle")
              .map((part) => ` · ${part}`)
              .join("")}
          </span>
          <Show when={stateLabel(s) === "Idle"}>
            <span class="sr-only">Idle</span>
          </Show>
        </span>
      )}
    </For>
  );
  const line = "flex w-full flex-wrap gap-x-3 gap-y-1 text-xs text-muted";
  return (
    <Show
      when={isAdmin(me)}
      fallback={
        <div class={line}>
          <span class="flex items-center gap-1.5 tabular-nums">
            <span class={["size-1.5 shrink-0 rounded-full", overall().dot]} />
            <span class="text-foreground">{overall().label}</span>
            <Show when={overall().note}>{` · ${overall().note}`}</Show>
          </span>
        </div>
      }
    >
      <button
        type="button"
        aria-label="Open Workers"
        onClick={() => (props.close(), navigate("/administration/workers"))}
        class="grid w-full grid-cols-2 items-center gap-x-3 gap-y-1 rounded-sm text-left text-xs text-muted hover:text-foreground pointer-coarse:min-h-11"
      >
        {rows()}
      </button>
    </Show>
  );
}
