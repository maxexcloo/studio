// Applies core account events to the query cache. Each event patches or invalidates only the
// queries it affects; `reset` (the server could not replay a gap) refetches everything active.
// Plugin events (prefixed with the plugin ID) go to the plugin's own handlers.
import type { QueryClient } from "@tanstack/query-core";

import type { StoreMedia, StoreView, StudioEvent, StudioResponse } from "../../api/types.gen.ts";
import { addPreview, cachedJob, queueDrifted, upsertJob } from "./jobs.ts";
import { type Pages, patch, refreshSoon } from "./lists.ts";
import { cachedMedia, purgeMedia, upsertMedia, upsertOwnMedia } from "./media.ts";
import { keys, type MediaFilter } from "./queries.ts";
import { settingsKeys } from "./settings.ts";

export function applyEvent(client: QueryClient, event: StudioEvent) {
  switch (event.type) {
    case "reset":
      // A list out of view would refetch every page it holds when next shown, so it keeps its
      // first; one in view keeps its pages, and so the place it is read at.
      for (const query of client.getQueryCache().getAll()) {
        const data = query.state.data as Pages<unknown> | undefined;
        if (!query.getObserversCount() && data?.pages && data.pages.length > 1)
          client.setQueryData(query.queryKey, {
            pages: data.pages.slice(0, 1),
            pageParams: data.pageParams.slice(0, 1),
          });
      }
      // Previews exist only as events; running jobs send newer ones. Models join the batch that
      // returning to the page and job events read them in, so they're read once.
      void client.invalidateQueries({
        predicate: ({ queryKey: [key] }) => key !== keys.previewLists[0] && key !== keys.models[0],
      });
      refreshSoon(client, keys.models);
      break;
    case "job.cancelled":
    case "job.cancelling":
    case "job.done":
    case "job.failed":
    case "job.fallback":
    case "job.moved":
    case "job.progress":
    case "job.queued": {
      const was = cachedJob(client, event.payload.id)?.status;
      upsertJob(client, event.payload);
      for (const queryKey of affected(was, event.payload.status)) refreshSoon(client, queryKey);
      if (event.type === "job.failed") void client.invalidateQueries({ queryKey: keys.failedJobs });
      break;
    }
    case "queue.state":
      client.setQueryData(keys.queue, event.payload);
      // Whether anyone is here follows the queue.
      void client.invalidateQueries({ queryKey: settingsKeys.assistant });
      if (queueDrifted(client, event.payload))
        void client.invalidateQueries({ queryKey: keys.queueJobs });
      break;
    case "queue.cleared":
      for (const queryKey of [
        keys.failedJobs,
        keys.queue,
        keys.queueJobs,
        settingsKeys.jobs,
        settingsKeys.maintenance,
      ])
        void client.invalidateQueries({ queryKey });
      break;
    case "models.paused":
      client.setQueryData(settingsKeys.pausedModels, event.payload.models);
      break;
    case "job.partial":
      addPreview(client, event.payload);
      break;
    case "job.step": {
      // Between saves only the progress comes, on the job as last heard.
      const job = cachedJob(client, event.payload.id);
      if (job?.status === "running")
        upsertJob(client, { ...job, progress: event.payload.progress });
      break;
    }
    case "media.created":
      upsertMedia(client, event.payload);
      if (!event.payload.hidden) refreshSummaries(client);
      if (event.payload.setId) refreshSoon(client, keys.sets);
      break;
    case "media.marked": {
      // A viewed mark stays in the item's own record (see marksMutation); a list filtered on it
      // refetches when the viewer closes.
      const before = cachedMedia(client, event.payload.id);
      if (onlyViewedChanged(before, event.payload)) upsertOwnMedia(client, event.payload);
      else upsertMedia(client, event.payload);
      // A mark counts only among the item's own kind.
      if (summarised(before, event.payload)) refreshSummaries(client, event.payload.kind);
      break;
    }
    case "media.updated":
    case "media.verdict": {
      const before = cachedMedia(client, event.payload.id);
      upsertMedia(client, event.payload);
      if (summarised(before, event.payload)) refreshSummaries(client);
      break;
    }
    case "media.deleted": {
      const before = cachedMedia(client, event.payload.id);
      const setId = before?.setId;
      purgeMedia(client, event.payload.id);
      if (!before?.hidden) refreshSummaries(client);
      if (setId !== undefined) refreshSoon(client, keys.sets);
      break;
    }
    case "media.embedded":
      refreshSoon(client, settingsKeys.descriptions);
      void client.invalidateQueries({
        predicate: ({ queryKey }) => {
          if (queryKey[0] !== keys.mediaLists[0]) return false;
          const filter = queryKey[1] as MediaFilter | undefined;
          return Boolean(filter?.similar || filter?.q);
        },
      });
      break;
    case "gallery.purged":
      for (const id of event.payload.ids ?? []) purgeMedia(client, id);
      refreshSummaries(client);
      void client.invalidateQueries({ queryKey: keys.sets });
      break;
    case "set.updated": {
      // A set's title shows on its card and on each of its items.
      const { id, title } = event.payload;
      void client.invalidateQueries({ queryKey: keys.sets });
      const titled = (item: StoreMedia) =>
        item.setId === id ? { ...item, setTitle: title } : item;
      client.setQueriesData<Pages<StoreMedia>>(
        { queryKey: keys.mediaLists },
        (data) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({ ...page, items: page.items?.map(titled) ?? null })),
          },
      );
      client.setQueriesData<StoreMedia>({ queryKey: keys.items }, (item) => item && titled(item));
      break;
    }
    case "shares.created":
    case "shares.revoked":
      void client.invalidateQueries({ queryKey: keys.shares(event.payload.mediaId) });
      break;
    case "gallery.view.saved": {
      // A new view's place in the list is the server's to decide.
      const view = event.payload;
      const views = client.getQueryData<StoreView[] | null>(keys.views);
      if (views?.some((v) => v.id === view.id)) {
        patch<StoreView[]>(client, keys.views, (list) =>
          list.map((v) => (v.id === view.id ? view : v)),
        );
      } else {
        void client.invalidateQueries({ queryKey: keys.views });
      }
      break;
    }
    case "gallery.collection.saved":
    case "gallery.collection.deleted": {
      // Counts and names live in the list; a changed membership changes that collection's media.
      const { id } = event.payload;
      void client.invalidateQueries({ queryKey: keys.collections });
      void client.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === keys.mediaLists[0] &&
          (queryKey[1] as MediaFilter | undefined)?.collection === id,
      });
      break;
    }
    case "gallery.view.deleted": {
      const { id } = event.payload;
      patch<StoreView[] | null>(
        client,
        keys.views,
        (views) => views?.filter((v) => v.id !== id) ?? null,
      );
      break;
    }
    case "preferences.changed":
      client.setQueryData(keys.preferences, event.payload);
      break;
    case "account.changed":
    case "group.changed":
    case "group.default":
    case "model.policy.changed":
      for (const queryKey of [keys.me, keys.models, keys.admin, settingsKeys.owners])
        void client.invalidateQueries({ queryKey });
      break;
    case "descriptions.progress":
      client.setQueryData(settingsKeys.descriptions, event.payload);
      break;
    case "session.revoked":
      patch<StudioResponse<"GET /api/sessions">>(
        client,
        settingsKeys.sessions,
        (sessions) => sessions?.filter((session) => session.id !== event.payload.id) ?? null,
      );
      break;
  }
}

const unfinished = (status?: string) => ["queued", "running", "cancelling"].includes(status ?? "");

/**
 * What a job's change of state (not its progress) changes beyond the queue, read once per burst:
 * queue counts, each service's load and the jobs list on any change; a model's state as a job
 * starts or ends; the unfinished count as a job joins or leaves it; usage as a job is added or
 * ends; the failed list as a job fails or leaves failure. An unknown earlier state changes all.
 */
function affected(was: string | undefined, now: string) {
  if (was === now) return [];
  const ended = !unfinished(now);
  return [
    keys.queue,
    keys.services,
    settingsKeys.jobs,
    ...(!was || now === "running" || ended ? [keys.models] : []),
    ...(!was || unfinished(was) !== unfinished(now) ? [settingsKeys.maintenance] : []),
    ...(!was || ended ? [settingsKeys.usage] : []),
  ];
}

function onlyViewedChanged(before: StoreMedia | undefined, after: StoreMedia) {
  if (!before) return false;
  const { viewedAt: _before, ...rest } = before;
  const { viewedAt: _after, ...next } = after;
  return JSON.stringify(rest) === JSON.stringify(next);
}

/** Fields no summary reads; of `viewedAt`, only whether it is set counts. */
const UNCOUNTED = new Set([
  "fallback",
  "issue",
  "setTitle",
  "sourceMetadata",
  "thumbhash",
  "timing",
]);
const counted = (item: StoreMedia) =>
  JSON.stringify({ ...item, viewedAt: item.viewedAt !== undefined }, (key, value: unknown) =>
    UNCOUNTED.has(key) ? undefined : value,
  );

/** Whether a change to an item can change the summaries, which count no hidden item. */
function summarised(before: StoreMedia | undefined, after: StoreMedia) {
  if (!before) return true;
  if (before.hidden && after.hidden) return false;
  return counted(before) !== counted(after);
}

/**
 * Facet counts, page counts, timelines and each account's gallery size summarise the whole gallery,
 * so a change they can count rereads them, once per burst of changes.
 */
function refreshSummaries(client: QueryClient, kind?: string) {
  for (const queryKey of [
    kind ? [...keys.facetLists, { kind }] : keys.facetLists,
    kind ? keys.pageCounts(kind) : keys.pageCountLists,
    kind ? [...keys.timelines, { kind }] : keys.timelines,
    settingsKeys.owners,
  ])
    refreshSoon(client, queryKey);
}
