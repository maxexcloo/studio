// Connects the account event stream to the query cache and any loaded plugins.
import { MutationCache, QueryClient } from "@tanstack/react-query";

import { StudioError } from "./api/client.ts";
import { applyComposerEvent } from "./cache/composer.ts";
import { applyEvent } from "./cache/events.ts";
import { createBus } from "./events/bus.ts";
import { openStream } from "./events/stream.ts";
import { origin, platformFetch } from "./platform/http";
import { lifecycle } from "./platform/lifecycle";
import { createRegistry, type Registry } from "./plugins/registry.ts";

/** Events keep cached data current, so queries never refetch on a timer, focus or reconnect. */
export function createQueryClient(onMutationError: (error: Error) => void) {
  return new QueryClient({
    // Every failed change reaches the app's one failure notice, except a form's own, which it
    // shows inline (`meta.inlineError`); optimistic rollbacks stay per mutation.
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => {
        if (!mutation.meta?.inlineError) onMutationError(error);
      },
    }),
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

export function startSync(client: QueryClient) {
  const bus = createBus();
  const listeners = new Set<() => void>();
  let registry = createRegistry([]);
  bus.onEvery((event) => {
    applyEvent(client, event);
    applyComposerEvent(client, event);
    registry.handle(client, event);
  });
  const stream = openStream({
    fetch: platformFetch,
    lifecycle,
    receive: bus.emit,
    url: `${origin}/api/events`,
  });
  return {
    bus,
    close() {
      stream.close();
    },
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
