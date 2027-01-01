// Applies core account events to the query cache. Each event patches or invalidates only the
// queries it affects; `reset` (the server could not replay a gap) refetches everything active.
// Plugin events (prefixed with the plugin ID) go to the plugin's own handlers.
import type { QueryClient } from "@tanstack/query-core";

import type {
  HttpapiSavedVoices,
  StoreCharacter,
  StoreMedia,
  StorePreferences,
  StoreView,
  StudioEvent,
  StudioResponse,
} from "../../api/types.gen.ts";
import {
  invalidate,
  type Pages,
  patch,
  queriesUnder,
  refreshSoon,
  remove,
} from "../cache/lists.ts";
import {
  holdsKind,
  keys,
  VIDEO_AUDIO,
  type MediaFilter,
  queries,
  type SetFilter,
} from "../cache/queries.ts";
import { settingsKeys } from "../cache/settings.ts";
import { sameBut } from "../cache/share.ts";
import {
  addPreview,
  cachedJob,
  queueDrifted,
  settleFailed,
  stepJob,
  upsertJob,
} from "../items/jobs.ts";
import { cachedMedia, purgeMedia, upsertMedia, upsertOwnMedia } from "../items/media.ts";
import { assistantKeys } from "../prompts/assistant.ts";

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
      invalidate(client, {
        predicate: ({ queryKey: [key] }) => key !== keys.previewLists[0] && key !== keys.models[0],
      });
      refreshSoon(client, keys.models);
      break;
    case "job.cancelled":
    case "job.cancelling":
    case "job.done":
    case "job.failed":
    case "job.fallback":
    case "job.progress":
    case "job.queued": {
      const was = cachedJob(client, event.payload.id)?.status;
      upsertJob(client, event.payload);
      for (const queryKey of affected(was, event.payload.status)) refreshSoon(client, queryKey);
      break;
    }
    case "queue.state":
      client.setQueryData(keys.queue, event.payload);
      // Whether anyone is here follows the queue.
      invalidate(client, { queryKey: settingsKeys.assistant });
      if (queueDrifted(client, event.payload)) invalidate(client, { queryKey: keys.queueJobs });
      break;
    case "queue.moved":
      for (const job of event.payload ?? []) upsertJob(client, job);
      break;
    case "queue.cleared":
      invalidate(client, { queryKey: settingsKeys.jobs });
      void countCleared(client);
      break;
    case "models.paused":
      client.setQueryData(settingsKeys.pausedModels, event.payload.models);
      break;
    case "update.changed":
      client.setQueryData(settingsKeys.update, event.payload);
      break;
    case "job.partial":
      addPreview(client, event.payload);
      break;
    case "job.step":
      stepJob(client, event.payload);
      break;
    case "media.created":
      upsertMedia(client, event.payload);
      if (!event.payload.hidden) refreshSummaries(client, event.payload.kind);
      if (event.payload.setId) refreshSetsFor(client, event.payload);
      // A clip back from the trash brings the voice saved from it.
      if (event.payload.kind === "audio") invalidate(client, { queryKey: keys.savedVoices });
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
    case "media.updated": {
      const before = cachedMedia(client, event.payload.id);
      upsertMedia(client, event.payload);
      if (summarised(before, event.payload)) refreshSummaries(client, event.payload.kind);
      break;
    }
    case "media.verdict": {
      upsertMedia(client, event.payload);
      // An optimistic verdict already patched the cached item before its event arrived, so
      // `summarised` would see no change; any visible item's verdict changes counts and timelines.
      if (!event.payload.hidden) refreshSummaries(client, event.payload.kind);
      break;
    }
    case "media.deleted": {
      const before = cachedMedia(client, event.payload.id);
      const setId = before?.setId;
      purgeMedia(client, event.payload.id);
      if (!before?.hidden) refreshSummaries(client, before?.kind);
      if (setId !== undefined) refreshSetsFor(client, before);
      const voices = client.getQueryData<HttpapiSavedVoices>(keys.savedVoices)?.voices;
      if (voices?.some((v) => v.media === event.payload.id))
        invalidate(client, { queryKey: keys.savedVoices });
      break;
    }
    case "media.embedded":
      refreshSoon(client, settingsKeys.descriptions);
      // One arrives per new item: each list reads again once per burst, never restarting a read.
      for (const { queryKey } of queriesUnder(client, keys.mediaLists)) {
        const filter = queryKey[1] as MediaFilter | undefined;
        if (filter?.similar) refreshSoon(client, queryKey, true);
      }
      break;
    case "gallery.purged":
      for (const id of event.payload.ids ?? []) purgeMedia(client, id);
      refreshSummaries(client);
      invalidate(client, { queryKey: keys.sets });
      break;
    case "gallery.unviewed":
    case "gallery.viewed": {
      const marked = new Set(event.payload.ids ?? []);
      if (!marked.size) break;
      const viewed = event.type === "gallery.viewed";
      const [from, to] = viewed ? ["pending", "reviewed"] : ["reviewed", "pending"];
      const now = Date.now();
      for (const id of marked) {
        const existing = client.getQueryData<StoreMedia>(keys.item(id));
        if (existing)
          upsertOwnMedia(client, {
            ...existing,
            viewedAt: viewed ? (existing.viewedAt ?? now) : undefined,
            review: existing.review === from ? to : existing.review,
          });
      }
      for (const { queryKey } of queriesUnder(client, keys.mediaLists)) {
        const filter = queryKey[1] as MediaFilter | undefined;
        if (filter?.review === "pending" || filter?.viewed === "false") {
          if (viewed)
            patch<Pages<StoreMedia>>(client, queryKey, (pages) => {
              let next = pages;
              for (const id of marked) next = remove(next, id);
              return next;
            });
          refreshSoon(client, queryKey, true);
        }
      }
      refreshSummaries(client);
      break;
    }
    case "set.updated": {
      // A set's title and notes show on its card, on each of its items and on its work's heading.
      const { id, title, notes } = event.payload;
      for (const queryKey of [keys.queueJobs, settingsKeys.jobs]) refreshSoon(client, queryKey);
      invalidate(client, { queryKey: keys.sets });
      const titled = (item: StoreMedia) =>
        item.setId === id ? { ...item, setTitle: title, setNotes: notes } : item;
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
    case "gallery.view.saved": {
      // A new view's place in the list is the server's to decide.
      const view = event.payload;
      const views = client.getQueryData<StoreView[] | null>(keys.views);
      if (views?.some((v) => v.id === view.id)) {
        patch<StoreView[]>(client, keys.views, (list) =>
          list.map((v) => (v.id === view.id ? view : v)),
        );
      } else {
        invalidate(client, { queryKey: keys.views });
      }
      break;
    }
    case "gallery.collection.saved":
    case "gallery.collection.deleted": {
      // Counts and names live in the list; a changed membership changes that collection's media, with
      // their timeline and filter counts, and the counts of the views saved in it.
      const { id } = event.payload;
      invalidate(client, { queryKey: keys.collections });
      invalidate(client, { queryKey: keys.views });
      invalidate(client, {
        predicate: ({ queryKey }) =>
          [keys.mediaLists[0], keys.timelines[0], keys.facetLists[0]].some(
            (k) => k === queryKey[0],
          ) && (queryKey[1] as MediaFilter | undefined)?.collection === id,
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
    case "character.saved":
      invalidate(client, { queryKey: keys.characters });
      reshown(client);
      break;
    case "character.deleted": {
      const { id } = event.payload;
      patch<StoreCharacter[] | null>(
        client,
        keys.characters,
        (list) => list?.filter((c) => c.id !== id) ?? null,
      );
      reshown(client);
      break;
    }
    case "voice.saved":
    case "voice.deleted":
      invalidate(client, { queryKey: keys.savedVoices });
      break;
    case "preferences.changed": {
      const before = client.getQueryData<StorePreferences>(keys.preferences);
      client.setQueryData(keys.preferences, event.payload);
      preferencesMoved(client, before, event.payload);
      break;
    }
    case "preferences.patched": {
      const before = client.getQueryData<StorePreferences>(keys.preferences);
      // Each setting comes whole, Appearance included. Alone they are not all the preferences, so a
      // cache without any takes them from the read under way, which may predate them.
      const apply = () =>
        client.setQueryData<StorePreferences>(
          keys.preferences,
          (p) => p && { ...p, ...event.payload },
        );
      apply();
      const query = client.getQueryCache().find({ exact: true, queryKey: keys.preferences });
      if (query?.state.fetchStatus === "fetching") void query.fetch().then(apply, () => {});
      preferencesMoved(client, before, { ...before, ...event.payload });
      break;
    }
    case "account.changed":
    case "group.changed":
    case "group.default":
      for (const queryKey of [
        keys.me,
        keys.models,
        keys.preferences,
        keys.admin,
        settingsKeys.owners,
      ])
        invalidate(client, { queryKey });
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

/** Reads again the models, which name the account's defaults, and the text ones its presets too. */
function preferencesMoved(
  client: QueryClient,
  before: StorePreferences | undefined,
  after: StorePreferences,
) {
  const text = (p?: StorePreferences) =>
    JSON.stringify([p?.chatPresets, p?.preferUncensored, p?.textModel]);
  if (text(before) !== text(after)) invalidate(client, { queryKey: assistantKeys.models });
  const media = (p?: StorePreferences) =>
    JSON.stringify([p?.editModel, p?.imageModel, p?.preferUncensored, p?.videoModel]);
  if (media(before) !== media(after)) invalidate(client, { queryKey: keys.models });
}

/** Reads the queue's counts after a clear, however old a read under way is, and settles the list by them. */
async function countCleared(client: QueryClient) {
  try {
    await client.cancelQueries({ exact: true, queryKey: keys.queue });
    const { failed } = await client.fetchQuery({ ...queries.queue(), staleTime: 0 });
    settleFailed(client, failed);
  } catch {
    invalidate(client, { queryKey: keys.queueJobs });
  }
}

/** Refreshes the counts and the lists narrowed to a character, as whom items show may have changed. */
function reshown(client: QueryClient) {
  invalidate(client, { queryKey: keys.facetLists });
  invalidate(client, {
    predicate: ({ queryKey }) =>
      queryKey[0] === keys.mediaLists[0] &&
      !!(queryKey[1] as MediaFilter | undefined)?.character?.length,
  });
}

const unfinished = (status?: string) => ["queued", "running", "cancelling"].includes(status ?? "");

/**
 * What a job's change of state (not its progress) changes beyond the queue, read once per burst:
 * queue counts, each service's load and the jobs list on any change; a model's state as a job
 * starts or ends; usage as a job is added or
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
    ...(!was || ended ? [settingsKeys.usage] : []),
    // New work can take a place ahead of jobs already listed, whose places then move along.
    ...(!was && now === "queued" ? [keys.queueJobs] : []),
  ];
}

function onlyViewedChanged(before: StoreMedia | undefined, after: StoreMedia) {
  return !!before && sameBut(before, after, VIEWED);
}
const VIEWED = new Set(["viewedAt"]);

/** Fields no summary reads; of `viewedAt`, only whether it is set counts. */
const UNCOUNTED = new Set([
  "fallback",
  "issue",
  "setNotes",
  "setTitle",
  "sourceMetadata",
  "thumbhash",
  "timing",
  "viewedAt",
]);

/** Whether a change to an item can change the summaries, which count no hidden item. */
function summarised(before: StoreMedia | undefined, after: StoreMedia) {
  if (!before) return true;
  if (before.hidden && after.hidden) return false;
  return (
    (before.viewedAt === undefined) !== (after.viewedAt === undefined) ||
    !sameBut(before, after, UNCOUNTED)
  );
}

/**
 * Refreshes only the cached set queries that could include `item` (matching its kind, origin and
 * originRef), so a Chat image never refetches Iterate's trails or another chat's sets.
 */
function refreshSetsFor(client: QueryClient, item?: StoreMedia) {
  if (!item) return refreshSoon(client, keys.sets);
  for (const query of queriesUnder(client, keys.sets)) {
    const filter =
      query.queryKey[1] === "all" ? (query.queryKey[2] as SetFilter | undefined) : undefined;
    if (filter) {
      if (item.kind && !holdsKind(filter.kind, item.kind)) continue;
      if (filter.origin && item.origin && filter.origin !== item.origin) continue;
      if (filter["origin-ref"] && item.originRef !== filter["origin-ref"]) continue;
      if (filter["origin-ref-prefix"] && !item.originRef?.startsWith(filter["origin-ref-prefix"]))
        continue;
    }
    refreshSoon(client, query.queryKey, true);
  }
}

/**
 * Facet counts, page counts, collection counts, timelines and each account's gallery size summarise
 * the whole gallery, so a change they can count rereads them, once per burst of changes.
 */
function refreshSummaries(client: QueryClient, kind?: string) {
  // The Videos page's own lists hold both kinds.
  const lists = kind === "image" ? [kind] : kind && [kind, VIDEO_AUDIO];
  for (const queryKey of [
    ...(lists
      ? lists.flatMap((kind) => [
          [...keys.facetLists, { kind }],
          [...keys.timelines, { kind }],
        ])
      : [keys.facetLists, keys.timelines]),
    kind ? keys.pageCounts(kind) : keys.pageCountLists,
    keys.collections,
    settingsKeys.owners,
  ])
    refreshSoon(client, queryKey);
}
