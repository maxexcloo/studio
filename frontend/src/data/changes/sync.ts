// Connects the account event stream to the query cache and any loaded plugins.
import { notifyManager, type QueryClient } from "@tanstack/query-core";

import { api, studioFetch } from "../../api/client.ts";
import type { StudioEvent } from "../../api/types.gen.ts";
import { refreshSoon } from "../cache/lists.ts";
import { keys } from "../cache/queries.ts";
import { applyLibraryEvent } from "../library/library-events.ts";
import { transferring } from "../library/library-keys.ts";
import { createRegistry, type Registry } from "../plugins/registry.ts";
import { applyAssistantEvent } from "../prompts/assistant.ts";
import { applyComposerEvent } from "../prompts/composer.ts";
import { type Away, watchAway } from "./away.ts";
import { applyEvent } from "./events.ts";
import { openStream, pageLifecycle } from "./stream.ts";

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
