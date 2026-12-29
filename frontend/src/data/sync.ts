// Connects the account event stream to the query cache and any loaded plugins.
import { MutationCache, notifyManager, QueryClient } from "@tanstack/query-core";

import { api, restarting, StudioError, studioFetch } from "../api/client.ts";
import type { StudioEvent } from "../api/types.gen.ts";
import { applyAssistantEvent } from "./cache/assistant.ts";
import { applyComposerEvent } from "./cache/composer.ts";
import { applyEvent } from "./cache/events.ts";
import { applyLibraryEvent } from "./cache/library-events.ts";
import { transferring } from "./cache/library-keys.ts";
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

/**
 * What an event says the latest of, where a newer one of its kind replaces it; undefined for one
 * that must be delivered. A download that ended is delivered at once, as a hidden tab draws no frame.
 */
function replaceable(event: StudioEvent) {
  switch (event.type) {
    case "descriptions.progress":
      return "";
    case "job.partial":
      return event.payload.url;
    case "job.step":
      return event.payload.id;
    case "library.download":
      return transferring(event.payload) ? event.payload.id : undefined;
  }
  return undefined;
}

/**
 * Coalesces high-frequency streaming and progress events once per animation frame while
 * flushing buffered events synchronously ahead of any structural event so causal ordering holds.
 */
export function coalesceEvents(
  deliver: (events: StudioEvent[]) => void,
  schedule: (flush: () => void) => () => void = (flush) => {
    if (typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(flush);
      return () => cancelAnimationFrame(id);
    }
    let active = true;
    queueMicrotask(() => active && flush());
    return () => {
      active = false;
    };
  },
) {
  let pending: StudioEvent[] = [];
  let cancel: (() => void) | undefined;

  const take = () => {
    cancel?.();
    cancel = undefined;
    const batch = pending;
    pending = [];
    return batch;
  };
  const flush = () => {
    const batch = take();
    if (batch.length) deliver(batch);
  };
  const enqueue = () => {
    cancel ??= schedule(flush);
  };

  return {
    cancel() {
      take();
    },
    push(event: StudioEvent) {
      if (event.type === "chat.delta" || event.type === "chat.thinking") {
        const existing = pending.find(
          (each): each is typeof event =>
            each.type === event.type &&
            each.payload.conversationId === event.payload.conversationId &&
            each.payload.turn === event.payload.turn,
        );
        if (existing) {
          existing.payload = {
            ...existing.payload,
            text: existing.payload.text + event.payload.text,
          };
        } else {
          pending.push({ ...event, payload: { ...event.payload } });
        }
        enqueue();
        return;
      }
      const subject = replaceable(event);
      if (subject !== undefined) {
        const at = pending.findIndex(
          (each) => each.type === event.type && replaceable(each) === subject,
        );
        if (at >= 0) pending[at] = event;
        else pending.push(event);
        enqueue();
        return;
      }
      const earlier = take();
      deliver(earlier.length ? [...earlier, event] : [event]);
    },
  };
}

export function startSync(client: QueryClient) {
  let registry = createRegistry([]);
  let reportAway = (_away: Away) => {};
  const dispatch = (event: StudioEvent) => {
    gather(event);
    for (const apply of [
      applyEvent,
      applyAssistantEvent,
      applyComposerEvent,
      applyLibraryEvent,
      registry.handle,
    ])
      try {
        apply(client, event);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
  };
  const queue = coalesceEvents((events) =>
    notifyManager.batch(() => {
      for (const event of events) dispatch(event);
    }),
  );
  const raw = openStream({
    fetch: studioFetch,
    lifecycle: pageLifecycle,
    // An event's cache updates reach subscribers together. A throwing handler is reported without
    // stopping the others or the stream.
    receive: (event) => queue.push(event),
    session: "/api/me",
    url: "/api/events",
  });
  const stream = {
    ...raw,
    close() {
      queue.cancel();
      raw.close();
    },
  };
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
