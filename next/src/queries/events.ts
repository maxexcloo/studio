import { createSignal } from "solid-js";
import { studioFetch } from "studio-web/client";
import { openStream, pageLifecycle } from "studio-web/stream";
import type { StudioEventMap } from "studio-web/types";

type On<K extends keyof StudioEventMap> = (payload: StudioEventMap[K]) => void;
const handlers = new Map<string, On<never>[]>();

/** Registers what an event does to the cache; each queries/ module owns its own events. */
export function onEvent<K extends keyof StudioEventMap>(type: K, handle: On<K>) {
  handlers.set(type, [...(handlers.get(type) ?? []), handle as On<never>]);
}

/** Whether the event stream is up; the queue shows Reconnecting… while it isn't. */
export const [connection, setConnection] = createSignal<"live" | "reconnecting" | "offline">(
  "live",
);

const stream = openStream({
  fetch: studioFetch,
  lifecycle: pageLifecycle,
  receive: (event) => handlers.get(event.type)?.forEach((handle) => handle(event.payload as never)),
  url: "/api/events",
});
stream.subscribe(() => {
  const { status } = stream.state();
  setConnection(
    status === "open" || status === "paused"
      ? "live"
      : status === "offline"
        ? "offline"
        : "reconnecting",
  );
});
