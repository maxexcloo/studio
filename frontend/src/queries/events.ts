// The account event stream: the data layer's sync patches the core cache and its plugins' caches, and
// the modules here register their own handlers with `onEvent`.
import { createSignal } from "solid-js";

import { ProxySignedOut } from "../api/client";
import type { StudioEvent, StudioEventMap, StudioResponse } from "../api/types.gen";
import { type Away, catalogue, keys, loadRegistry, startSync } from "../data/core";
import { toast } from "../ui/toast";
import { queryClient } from "./client";
import { isSignedOut, meQuery, toSignIn } from "./settings";

type On<K extends keyof StudioEventMap> = (payload: StudioEventMap[K]) => void;
const handlers = new Map<string, On<never>[]>();

export function onEvent<K extends keyof StudioEventMap>(type: K, handle: On<K>) {
  handlers.set(type, [...(handlers.get(type) ?? []), handle as On<never>]);
}

const own = (event: StudioEvent) =>
  handlers.get(event.type)?.forEach((handle) => handle(event.payload as never));
const sync = startSync(queryClient);
sync.setRegistry({ handle: (_client, event) => own(event) });
// Studio's enabled plugins decide which of the data layer's plugin handlers load; reload if they change after restart.
let loadedPlugins: string | undefined;
let loadSeq = 0;
const syncPlugins = (enabled: readonly string[]) => {
  const next = [...enabled].sort().join(",");
  if (next === loadedPlugins) return;
  loadedPlugins = next;
  const seq = ++loadSeq;
  void loadRegistry(catalogue, enabled).then(
    (plugins) => {
      if (seq !== loadSeq) return;
      sync.setRegistry({
        handle: (client, event) => {
          own(event);
          plugins.handle(client, event);
        },
      });
    },
    () => {
      if (seq === loadSeq) loadedPlugins = undefined;
    },
  );
};
void queryClient.fetchQuery(meQuery).then(
  (me) => syncPlugins(me.enabledPlugins ?? []),
  () => {},
);

/** Whether the event stream is up; the queue shows Reconnecting… while it isn't. */
export const [connection, setConnection] = createSignal<"live" | "reconnecting" | "offline">(
  "live",
);
// Set once the stream drops or fails to open, so its return is told; a first connection isn't.
let lost = false;
sync.stream.subscribe(() => {
  const state = sync.stream.state();
  const { status } = state;
  if (status === "signed-out") toSignIn(state.proxy);
  if (status === "offline" || status === "waiting" || (status === "connecting" && state.retrying))
    lost = true;
  else if (status === "open" && lost) {
    lost = false;
    toast("Connected");
  }
  setConnection(
    status === "open" || status === "paused"
      ? "live"
      : status === "offline"
        ? "offline"
        : "reconnecting",
  );
});

/** What finished while the app was away, as it returns (`features/shell/away.ts` tells of it). */
export const [away, setAway] = createSignal<Away>();
sync.onAway(setAway);

// A session that ended elsewhere shows as a 401 on any request.
// A failed refetch with data on screen shows nothing otherwise; one toast covers any number of them.
queryClient.getQueryCache().subscribe((event) => {
  if (event.type !== "updated") return;
  if (event.action.type === "success" && event.query.queryKey[0] === keys.me[0]) {
    const me = event.query.state.data as StudioResponse<"GET /api/me"> | undefined;
    if (me) syncPlugins(me.enabledPlugins ?? []);
    return;
  }
  if (event.action.type !== "error") return;
  if (isSignedOut(event.action.error)) toSignIn(event.action.error instanceof ProxySignedOut);
  else if (event.query.state.data !== undefined)
    toast.error("Couldn't refresh.", { id: "refresh-failed" });
});
queryClient.getMutationCache().subscribe((event) => {
  if (event.type === "updated" && event.action.type === "error" && isSignedOut(event.action.error))
    toSignIn(event.action.error instanceof ProxySignedOut);
});
