import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Pause, WandSparkles, WifiOff } from "lucide";
import { Errored, For, Loading, Show } from "solid-js";

import { sortedBy } from "../../lib/lists/sort";
import { dayLabel } from "../../lib/values/format";
import { connection } from "../../queries/account/events";
import { hasPlugin, isAdmin, useMe } from "../../queries/account/settings";
import { usePauseQueue, useQueueState } from "../../queries/jobs/jobs";
import { moneyLeft, quotaLeft, useTextCredits } from "../../queries/models/credits";
import { useServices } from "../../queries/models/models";
import { Button } from "../../ui/buttons/button";
import { Spinner } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";

/** Radiance's services in Studio's order, two to a row in Activity: Images and Videos, then Cloud and Text. */
export const KINDS: Record<string, string> = {
  images: "Images",
  videos: "Videos",
  cloud: "Cloud",
  text: "Text",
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
// An administrator's hold stops generations; Text goes on answering, and a fault still shows.
const isPaused = (s: Service, held?: boolean) =>
  s.paused || (!!held && s.id !== "text" && (s.state === "ready" || s.state === "configured"));
const Dot = (props: { service: Service; held?: boolean }) => (
  <span
    class={[
      "size-1.5 shrink-0 rounded-full",
      isPaused(props.service, props.held)
        ? "bg-warning"
        : (STATE[props.service.state]?.dot ?? "bg-muted"),
    ]}
  />
);
const stateLabel = (s: Service, held?: boolean) => {
  const serving = s.state === "ready" || s.state === "configured";
  return isPaused(s, held)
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

/** Each tone's box, then its icon: a hold, a lost connection, and one being made again. */
const TONES = {
  danger: ["border-danger/25 bg-danger-soft", "text-danger"],
  muted: ["border-separator bg-default", "text-muted"],
  warning: ["border-warning/25 bg-warning-soft", "text-warning"],
} as const;
/** A notice's button: a translucent fill, so it takes the tint it sits on. */
const ACTION =
  "shrink-0 text-xs [--button-bg-hover:color-mix(in_oklab,var(--foreground)_14%,transparent)] [--button-bg:color-mix(in_oklab,var(--foreground)_8%,transparent)]";
const Notice = (props: {
  tone: keyof typeof TONES;
  icon: JSX.Element;
  children: JSX.Element;
  action?: JSX.Element;
}) => (
  <div
    role="status"
    class={[
      "mb-2 flex min-h-12 items-center gap-2.5 rounded-lg border px-3 py-2 text-xs leading-snug text-foreground",
      TONES[props.tone][0],
    ]}
  >
    <span class={["flex shrink-0", TONES[props.tone][1]]}>{props.icon}</span>
    <span class="min-w-0 flex-1">{props.children}</span>
    {props.action}
  </div>
);

/**
 * Why the queue may not move: the event stream down (so a frozen queue reads as such), your queue
 * paused, or an administrator's hold on everyone's or on Dream alone, which links an administrator
 * to its home.
 */
export function Notices(props: { close: () => void }) {
  const state = useQueueState(),
    pause = usePauseQueue(),
    me = useMe(),
    navigate = useNavigate();
  const openWorkers = () => (
    <Show when={isAdmin(me)}>
      <Button
        size="sm"
        variant="secondary"
        class={ACTION}
        onClick={() => (props.close(), navigate("/administration/workers"))}
      >
        Open Workers
      </Button>
    </Show>
  );
  return (
    <>
      <Show when={connection() !== "live"}>
        <Show
          when={connection() === "reconnecting"}
          fallback={
            <Notice tone="danger" icon={<Icon of={WifiOff} class="size-3.5" />}>
              Offline. Activity updates when you reconnect.
            </Notice>
          }
        >
          <Notice tone="muted" icon={<Spinner class="size-3.5" />}>
            Reconnecting…
          </Notice>
        </Show>
      </Show>
      <Show when={state.data?.paused}>
        <Notice
          tone="warning"
          icon={<Icon of={Pause} class="size-3.5 fill-current" />}
          action={
            <Button
              size="sm"
              variant="secondary"
              class={ACTION}
              onClick={() => pause.mutate(false)}
            >
              Resume
            </Button>
          }
        >
          Paused. Resume to start waiting work.
        </Notice>
      </Show>
      <Show when={state.data?.held}>
        <Notice
          tone="warning"
          icon={<Icon of={Pause} class="size-3.5 fill-current" />}
          action={openWorkers()}
        >
          Paused by an administrator.
        </Notice>
      </Show>
      <Show when={state.data?.dreamHeld && hasPlugin(me, "dream")}>
        <Notice
          tone="warning"
          icon={<Icon of={WandSparkles} class="size-3.5" />}
          action={openWorkers()}
        >
          Dream is paused by an administrator.
        </Notice>
      </Show>
    </>
  );
}

/**
 * Each service's state for administrators, or a single plain status line for everyday accounts so
 * fleet worker lanes stay out of everyday views.
 */
export function Health(props: { close: () => void }) {
  const services = useServices(),
    state = useQueueState(),
    me = useMe(),
    navigate = useNavigate();
  const held = () => !!state.data?.held;
  const active = () => running(services.data ?? undefined);
  const overall = () => {
    const list = active();
    const bad = list.some((s) => s.state === "failed" || s.state === "offline");
    const busy = list.some((s) => s.running > 0 || s.queued > 0);
    const loading = list.some((s) => s.loading > 0);
    const paused = held() || (list.length > 0 && list.every((s) => s.paused));
    if (bad) return { label: "Unavailable", dot: "bg-danger" };
    if (paused) return { label: "Paused", dot: "bg-warning" };
    if (busy) return { label: "Busy", dot: "bg-success" };
    if (loading) return { label: "Loading", dot: "bg-success" };
    return { label: "Ready", dot: "bg-success" };
  };
  const rows = () => (
    <For each={active()} keyed={(s) => s.id}>
      {(s) => (
        <span
          class="flex min-w-0 items-center gap-1.5 tabular-nums"
          title={`${s().running} running · ${s().queued} waiting · ${s().resident} of ${s().models} models loaded`}
        >
          <Dot service={s()} held={held()} />
          <span class="truncate">
            <span class="text-foreground">{KINDS[s().id] ?? s().id}</span>
            {[stateLabel(s(), held()), s().queued && `${s().queued} Waiting`]
              .filter((part) => part && part !== "Idle")
              .map((part) => ` · ${part}`)
              .join("")}
          </span>
          <Show when={stateLabel(s(), held()) === "Idle"}>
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
          </span>
        </div>
      }
    >
      <button
        type="button"
        aria-label="Open Workers"
        onClick={() => (props.close(), navigate("/administration/workers"))}
        class="grid w-full grid-cols-2 items-center gap-x-3 gap-y-1 rounded-sm text-left text-xs text-muted outline-none hover:text-foreground focus-visible:status-focused pointer-coarse:min-h-11"
      >
        {rows()}
      </button>
      <Show when={hasPlugin(me, "cloud")}>
        <Loading fallback={null}>
          <Errored fallback={null}>
            <CloudCredit close={props.close} />
          </Errored>
        </Loading>
      </Show>
    </Show>
  );
}

/**
 * What is left with each cloud provider that reports it, for administrators, under the services: a
 * line that opens Connections, where each has its dashboard. It stays away until they answer.
 */
function CloudCredit(props: { close: () => void }) {
  const credits = useTextCredits(),
    navigate = useNavigate();
  const report = () => (credits.isSuccess ? credits.data : undefined);
  const accounts = () =>
    sortedBy(report()?.providers ?? [], (p) => p.label).map((p) => ({
      label: p.label,
      left: p.reason
        ? "Unavailable"
        : p.used === undefined
          ? moneyLeft(p) && `${moneyLeft(p)} Left`
          : `${quotaLeft(p)}% Left`,
      title:
        p.reason ??
        [
          p.used !== undefined && "Weekly Quota",
          p.used !== undefined && report()?.held && "Running Locally",
          p.resetsAt && `Resets ${dayLabel(Date.parse(p.resetsAt))}`,
        ]
          .filter(Boolean)
          .join(" · "),
    }));
  return (
    <Show when={accounts().length}>
      <button
        type="button"
        aria-label="Open Cloud Credit"
        onClick={() => (props.close(), navigate("/administration/connections"))}
        class="mt-1.5 flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-sm text-left text-xs text-muted tabular-nums outline-none hover:text-foreground focus-visible:status-focused pointer-coarse:min-h-11"
      >
        <For each={accounts()} keyed={(p) => p.label}>
          {(p) => (
            <span title={p().title || undefined}>
              <span class="text-foreground">{p().label}</span>
              {p().left && ` · ${p().left}`}
            </span>
          )}
        </For>
      </button>
    </Show>
  );
}
