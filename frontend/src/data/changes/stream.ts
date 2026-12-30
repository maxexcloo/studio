// One account event stream over EventSource. Its own reconnects resend Last-Event-ID; a new one
// says where it left off with `?since=`, so Studio replays what was missed either way. The first
// sends `?age=` instead (how long ago the page began reading), and Studio resets it if anything
// changed since. The stream closes while the app is hidden or offline (Studio then delivers Push
// instead) and reopens at once when it returns; a refused stream backs off exponentially with
// jitter, one timer at a time.
import { fromProxy, openedUnnamed, studioEvents } from "../../api/client.ts";
import { STUDIO_EVENT_NAMES, type StudioEvent } from "../../api/types.gen.ts";

type StreamState =
  /** `retrying` once a connection has failed, until one opens. */
  | { retrying: boolean; status: "connecting" }
  | { status: "offline" }
  | { status: "open" }
  | { status: "paused" }
  /** `proxy` when a sign-in proxy's session ended rather than Studio's. */
  | { proxy: boolean; status: "signed-out" }
  | { retryAt: number; status: "waiting" };

/** Whether the app can hold a stream open, and a way to hear when that changes. */
export type Lifecycle = {
  online: () => boolean;
  subscribe: (change: () => void) => () => void;
  visible: () => boolean;
};

/** The page's network and visibility, which decide whether the event stream stays open. */
export const pageLifecycle: Lifecycle = {
  online: () => navigator.onLine,
  subscribe(change) {
    window.addEventListener("online", change);
    window.addEventListener("offline", change);
    document.addEventListener("visibilitychange", change);
    return () => {
      window.removeEventListener("online", change);
      window.removeEventListener("offline", change);
      document.removeEventListener("visibilitychange", change);
    };
  },
  visible: () => document.visibilityState === "visible",
};

type StreamOptions = {
  fetch: typeof fetch;
  lifecycle: Lifecycle;
  receive: (event: StudioEvent) => void;
  /** Answers 401, or a proxy's redirect, once the session has ended, which alone stops retrying. */
  session: string;
  url: string;
};

const FIRST_RETRY_MS = 1000;
const LAST_RETRY_MS = 30_000;
/** Studio sends a heartbeat every 15 s; three missed ones mean the connection is dead. */
const SILENCE_MS = 45_000;

export function retryDelay(attempt: number, random = Math.random()) {
  const ceiling = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** attempt);
  return Math.round(ceiling * (0.5 + random / 2));
}

export function openStream({ fetch: ask, lifecycle, receive, session, url }: StreamOptions) {
  const listeners = new Set<() => void>();
  let state: StreamState = { status: "paused" };
  let lastEventId = "";
  let attempt = 0;
  let source: EventSource | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;

  function set(next: StreamState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function stop() {
    source?.close();
    source = undefined;
    clearTimeout(retry);
    clearTimeout(silence);
  }

  async function fail(current: EventSource) {
    if (source !== current) return;
    stop();
    const delay = retryDelay(attempt++);
    set({ retryAt: Date.now() + delay, status: "waiting" });
    // EventSource hides why a stream was refused; an ended session says so here.
    const response = await ask(session, { redirect: "manual" }).catch(() => undefined);
    if (source || state.status !== "waiting") return;
    const proxy = !!response && fromProxy(response);
    if (proxy || response?.status === 401) set({ proxy, status: "signed-out" });
    else retry = setTimeout(connect, delay);
  }

  function listen(current: EventSource) {
    clearTimeout(silence);
    silence = setTimeout(() => void fail(current), SILENCE_MS);
  }

  function connect() {
    stop();
    const current = studioEvents(
      lastEventId
        ? `${url}?since=${encodeURIComponent(lastEventId)}`
        : `${url}?age=${Math.round(Date.now() - performance.timeOrigin)}`,
    );
    source = current;
    set({ retrying: attempt > 0, status: "connecting" });
    current.onopen = () => {
      attempt = 0;
      set({ status: "open" });
      listen(current);
    };
    // A dropped connection reopens by itself; a refused one closes and is ours to retry, as is one
    // whose address doesn't say whose page this is.
    current.onerror = () => {
      if (current.readyState === EventSource.CLOSED || openedUnnamed(current)) void fail(current);
      else if (source === current) set({ retrying: true, status: "connecting" });
    };
    for (const type of STUDIO_EVENT_NAMES)
      current.addEventListener(type, (event) => {
        listen(current);
        const { data, lastEventId: id } = event as MessageEvent<string>;
        // `reset` and heartbeats carry no ID, so the last real one stays the place to resume.
        if (id) lastEventId = id;
        receive({ payload: JSON.parse(data), type } as StudioEvent);
      });
  }

  function update() {
    if (!lifecycle.online()) {
      stop();
      set({ status: "offline" });
    } else if (!lifecycle.visible()) {
      stop();
      set({ status: "paused" });
    } else if (state.status !== "open" && state.status !== "connecting") {
      connect();
    }
  }

  const unsubscribe = lifecycle.subscribe(update);
  update();

  return {
    close() {
      unsubscribe();
      stop();
      listeners.clear();
    },
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
