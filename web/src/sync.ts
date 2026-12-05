// Connects the account event stream to the query cache and any loaded plugins.
import { QueryClient } from "@tanstack/react-query";

import { StudioError } from "./api/client.ts";
import { applyEvent } from "./cache/events.ts";
import { createBus } from "./events/bus.ts";
import { openStream, type Lifecycle } from "./events/stream.ts";
import { createRegistry, type Registry } from "./plugins/registry.ts";

/** Events keep cached data current, so queries never refetch on a timer, focus or reconnect. */
export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
        retry: (failures, error) =>
          failures < 2 &&
          error instanceof StudioError &&
          (error.status === 0 || error.status >= 500),
        staleTime: Infinity,
      },
    },
  });
}

export type SyncOptions = { fetch: typeof fetch; lifecycle: Lifecycle; origin: string };

export function startSync(client: QueryClient, { fetch, lifecycle, origin }: SyncOptions) {
  const bus = createBus();
  const listeners = new Set<() => void>();
  let registry = createRegistry([]);
  bus.onEvery((event) => {
    applyEvent(client, event);
    registry.handle(client, event);
  });
  const stream = openStream({ fetch, lifecycle, receive: bus.emit, url: `${origin}/api/events` });
  return {
    bus,
    close: stream.close,
    registry: () => registry,
    /** Swaps in the registry once enabled plugins have loaded, so their contributions appear. */
    setRegistry: (next: Registry) => {
      registry = next;
      for (const listener of listeners) listener();
    },
    stream,
    subscribeRegistry: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type Sync = ReturnType<typeof startSync>;
