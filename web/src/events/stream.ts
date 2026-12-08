// One account event stream over fetch, so every reconnect sends Last-Event-ID and the server
// replays what was missed. The stream closes while the app is hidden or offline (Studio then
// delivers Push instead) and reopens at once when it returns; failures back off
// exponentially with jitter, one timer at a time.
import type { StudioEvent } from "../api/types.gen.ts";
import { createParser } from "./parse.ts";

export type StreamState =
  /** `retrying` once a connection has failed, until one opens. */
  | { retrying: boolean; status: "connecting" }
  | { status: "offline" }
  | { status: "open" }
  | { status: "paused" }
  | { status: "signed-out" }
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

export type StreamOptions = {
  fetch: typeof fetch;
  lifecycle: Lifecycle;
  receive: (event: StudioEvent) => void;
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

export function openStream({ fetch, lifecycle, receive, url }: StreamOptions) {
  const listeners = new Set<() => void>();
  let state: StreamState = { status: "paused" };
  let lastEventId = "";
  let attempt = 0;
  let connection: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;

  function set(next: StreamState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function stop() {
    connection?.abort();
    connection = undefined;
    clearTimeout(retry);
    clearTimeout(silence);
  }

  function fail(current: AbortController) {
    if (connection !== current) return;
    stop();
    const delay = retryDelay(attempt++);
    retry = setTimeout(connect, delay);
    set({ retryAt: Date.now() + delay, status: "waiting" });
  }

  function listen(current: AbortController) {
    clearTimeout(silence);
    silence = setTimeout(() => fail(current), SILENCE_MS);
  }

  async function read(current: AbortController, body: ReadableStream<Uint8Array>) {
    const parse = createParser((message) => {
      // `reset` carries no ID; keeping the last real one lets the next reconnect resume.
      if (message.id) lastEventId = message.id;
      receive({ payload: JSON.parse(message.data), type: message.event } as StudioEvent);
    });
    const decoder = new TextDecoder();
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      listen(current);
      parse(decoder.decode(value, { stream: true }));
    }
  }

  async function connect() {
    stop();
    const current = new AbortController();
    connection = current;
    set({ retrying: attempt > 0, status: "connecting" });
    try {
      const headers: Record<string, string> = { Accept: "text/event-stream" };
      if (lastEventId) headers["Last-Event-ID"] = lastEventId;
      const response = await fetch(url, { headers, signal: current.signal });
      if (connection !== current) return;
      if (response.status === 401) {
        stop();
        set({ status: "signed-out" });
        return;
      }
      if (!response.ok || !response.body)
        throw new Error(`Event stream returned ${response.status}`);
      attempt = 0;
      set({ status: "open" });
      listen(current);
      await read(current, response.body);
    } catch {
      // Aborts come from stop(); fail() ignores connections that are no longer current.
    }
    fail(current);
  }

  function update() {
    if (!lifecycle.online()) {
      stop();
      set({ status: "offline" });
    } else if (!lifecycle.visible()) {
      stop();
      set({ status: "paused" });
    } else if (state.status !== "open" && state.status !== "connecting") {
      void connect();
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
    /** Starts over without a resume point, such as when the account's credentials change. */
    restart() {
      stop();
      lastEventId = "";
      attempt = 0;
      state = { status: "paused" };
      update();
    },
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type EventStream = ReturnType<typeof openStream>;
