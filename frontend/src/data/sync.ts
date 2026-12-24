// Connects the account event stream to the query cache and any loaded plugins.
import { MutationCache, notifyManager, QueryClient } from "@tanstack/query-core";

import { api, restarting, StudioError, studioFetch } from "../api/client.ts";
import { applyComposerEvent } from "./cache/composer.ts";
import { applyEvent } from "./cache/events.ts";
import { applyLibraryEvent } from "./cache/library-events.ts";
import { refreshSoon } from "./cache/lists.ts";
import { keys } from "./cache/queries.ts";
import { share } from "./cache/share.ts";
import { type Away, watchAway } from "./events/away.ts";
import { openStream, pageLifecycle } from "./events/stream.ts";
import { createRegistry, type Registry } from "./plugins/registry.ts";

/**
 * Events keep cached data current, so queries never refetch on a timer, focus or reconnect. Query
 * functions take no `signal`: with one, a fetch is aborted when its last observer unmounts, and a
 * view still reading that query's data gets the cancellation as an error.
 */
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
      // Offline, reads and changes fail at once ("You're offline."), changes rolling back, rather
      // than pausing until the browser reports a connection.
      mutations: { networkMode: "always" },
      queries: {
        networkMode: "always",
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
        // The client already rides out a restart and network failures; other server errors
        // get two more tries.
        retry: (failures, error) =>
          failures < 2 &&
          error instanceof StudioError &&
          error.status >= 500 &&
          !restarting.has(error.status),
        staleTime: Infinity,
        structuralSharing: (last, next) => (last === undefined ? next : share(last, next)),
      },
    },
  });
}

export function startSync(client: QueryClient) {
  let registry = createRegistry([]);
  let reportAway = (_away: Away) => {};
  const stream = openStream({
    fetch: studioFetch,
    lifecycle: pageLifecycle,
    // An event's cache updates reach subscribers together. A throwing handler is reported without
    // stopping the others or the stream.
    receive: (event) =>
      notifyManager.batch(() => {
        gather(event);
        for (const apply of [applyEvent, applyComposerEvent, applyLibraryEvent, registry.handle])
          try {
            apply(client, event);
          } catch (error) {
            queueMicrotask(() => {
              throw error;
            });
          }
      }),
    session: "/api/me",
    url: "/api/events",
  });
  const gather = watchAway({
    lifecycle: pageLifecycle,
    recent: async (since) => {
      const { items } = await api.request("GET /api/media", {
        query: { limit: "100", sort: "newest" },
      });
      return (items ?? []).filter((m) => m.createdAt >= since);
    },
    report: (away) => reportAway(away),
  });
  // Radiance sends no event when a model's state changes, so returning to the page reads the
  // models again, in one batch with the events the stream replays then.
  pageLifecycle.subscribe(() => {
    if (pageLifecycle.visible()) refreshSoon(client, keys.models);
  });
  return {
    /** Hears what finished while the app was hidden or offline, once the stream has caught up. */
    onAway: (report: (away: Away) => void) => {
      reportAway = report;
    },
    /** Swaps in the registry once enabled plugins have loaded, so their events reach them. */
    setRegistry: (next: Registry) => {
      registry = next;
    },
    stream,
  };
}

export type Sync = ReturnType<typeof startSync>;
