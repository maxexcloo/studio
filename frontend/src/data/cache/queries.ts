// Query keys and options for the core routes. Events keep these fresh, so none goes stale on a
// timer; each root key is owned by one event handler in changes/events.ts.
import { type QueryClient } from "@tanstack/query-core";

import { api, restarting, StudioError } from "../../api/client.ts";
import type { StoreJob, StoreMedia, StudioRoutes } from "../../api/types.gen.ts";
import { liveJob, liveJobs } from "./job-progress.ts";
import { infiniteQueryOptions, queryOptions } from "./options.ts";

export type MediaFilter = Omit<StudioRoutes["GET /api/media"]["query"], "cursor" | "limit">;
type FacetFilter = StudioRoutes["GET /api/gallery/filters"]["query"];
type TimelineFilter = StudioRoutes["GET /api/gallery/timeline"]["query"];
export type SetFilter = Omit<StudioRoutes["GET /api/sets"]["query"], "cursor" | "limit">;
export type Page<T> = {
  items: T[] | null;
  nextCursor?: string;
  pending?: boolean;
  /** A search's best matches come first, and its close ones, by ID, last. */
  ranked?: boolean;
  close?: number[];
};

/** Videos and audio together, as a filter names the kinds the Videos page lists. */
export const VIDEO_AUDIO = "video,audio";
/** Whether a filter's kind, which may name several, holds an item's; without one it holds every kind. */
export const holdsKind = (kinds: string | undefined, kind: string) =>
  !kinds || kinds.split(",").includes(kind);

export const keys = {
  admin: ["admin"],
  characters: ["characters"],
  collections: ["collections"],
  deployment: ["deployment"],
  pageCounts: (kind: string) => ["gallery-counts", kind],
  pageCountLists: ["gallery-counts"],
  derived: (id: number) => ["item", id, "derived"],
  detail: (id: number) => ["item", id, "detail"],
  facets: (filter: FacetFilter) => ["gallery-facets", filter],
  facetLists: ["gallery-facets"],
  item: (id: number) => ["item", id],
  items: ["item"],
  job: (id: number) => ["job", id],
  jobHistory: (id: number, at: number) => ["job-history", id, at],
  /** Each read of several jobs as they stand, by the first job of each. */
  jobBatches: ["jobs-batch"],
  jobBatch: (ids: number[]) => ["jobs-batch", ...ids] as const,
  me: ["me"],
  media: (filter: MediaFilter) => ["media", filter],
  /** Items a chat's card reads together. */
  mediaBatch: (ids: number[]) => ["media-batch", ...ids] as const,
  mediaLists: ["media"],
  models: ["models"],
  modelTimes: ["model-times"],
  notifications: ["notifications"],
  /** A running job's latest partial image of each output, in output order. */
  previews: (job: number) => ["previews", job],
  previewLists: ["previews"],
  /** What a reader of previews holds while it has no job to read. */
  previewsIdle: ["previews", "idle"],
  queue: ["queue"],
  /** The jobs the queue lists: waiting, running, stopping and failed ones not cleared. */
  queueJobs: ["queue-jobs"],
  preferences: ["preferences"],
  pushDevices: ["push-devices"],
  savedVoices: ["saved-voices"],
  services: ["services"],
  sets: ["sets"],
  /** Every list of runs read whole rather than page by page. */
  setsWhole: ["sets", "all"],
  timeline: (filter: TimelineFilter) => ["gallery-timeline", filter],
  timelines: ["gallery-timeline"],
  upscale: ["upscale"],
  upscales: (id: number) => ["item", id, "upscales"],
  shares: (id: number) => ["item", id, "shares"],
  signIn: ["sign-in"],
  versions: (id: number) => ["item", id, "versions"],
  views: ["views"],
  waveform: (id: number) => ["waveform", id],
} as const;

/** The job statuses the queue lists. */
export const queueStatuses = ["queued", "running", "cancelling", "failed"];

/** Requests for an item's own record under way, by ID. */
const reading = new Map<number, Promise<StoreMedia>>();
/**
 * Reads an item's own record, which both its `item` and `detail` queries hold: the first to be read
 * fills the other, and a first load shares a request under way. A later read asks again, as an answer
 * already on its way may predate the change it follows.
 */
async function readItem(
  client: QueryClient,
  id: number,
  own: readonly unknown[],
  other: readonly unknown[],
) {
  let asked = client.getQueryData(own) === undefined ? reading.get(id) : undefined;
  if (!asked) {
    const request = api.request("GET /api/media/{id}", { params: { id: String(id) } });
    asked = request;
    reading.set(id, request);
    const settled = () => void (reading.get(id) === request && reading.delete(id));
    request.then(settled, settled);
  }
  const item = await asked;
  // A copy already held may have changed since this was asked, so it stays.
  if (client.getQueryData(other) === undefined) client.setQueryData(other, item);
  return item;
}

const nextCursor = <T>(page: Page<T>) => page.nextCursor;

/**
 * How Radiance's models are read again: for as long as it is out of reach or starting (a 424 or a
 * restart's answer), waiting longer each time, and twice after another failure.
 */
export const untilRadianceAnswers = (failures: number, error: Error) =>
  error instanceof StudioError &&
  (error.status === 424 || (error.status >= 500 && (failures < 2 || restarting.has(error.status))));

export const queries = {
  admin: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin"),
      queryKey: keys.admin,
    }),
  characters: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/characters"),
      queryKey: keys.characters,
    }),
  /** Every set a filter keeps, read 100 at a time, for counts that mustn't depend on paging. */
  allSets: (filter: SetFilter) =>
    queryOptions({
      queryFn: async () => {
        const read = (cursor?: string) =>
          api.request("GET /api/sets", { query: { ...filter, cursor, limit: "100" } });
        const page = await read();
        const items = page.items ?? [];
        for (let cursor = page.nextCursor; cursor;) {
          const next = await read(cursor);
          items.push(...(next.items ?? []));
          cursor = next.nextCursor;
        }
        return items;
      },
      queryKey: [...keys.setsWhole, filter],
    }),
  collections: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/gallery/collections"),
      queryKey: keys.collections,
    }),
  /** The collections holding every one of these items; its key goes stale with the collections'. */
  collectionsHolding: (ids: number[]) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/gallery/collections/holding", { query: { id: ids.map(String) } }),
      queryKey: [...keys.collections, "holding", ...ids],
    }),
  deployment: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/settings/deployment"),
      queryKey: keys.deployment,
    }),
  /** The results that took an item as a reference without being made from it. */
  derived: (id: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/media/{id}/derived", { params: { id: String(id) } }),
      queryKey: keys.derived(id),
    }),
  /** An item's original file, frame rate, prompt history and timing, which only the item's own read carries. */
  detail: (id: number) =>
    queryOptions({
      queryFn: ({ client }) => readItem(client, id, keys.detail(id), keys.item(id)),
      queryKey: keys.detail(id),
      select: ({ fileName, fileSize, frameRate, history, timing }) => ({
        fileName,
        fileSize,
        frameRate,
        history,
        timing,
      }),
    }),
  /** How many items in the filter carry each facet value. */
  facets: (filter: FacetFilter) =>
    queryOptions({
      queryFn: () => api.request("GET /api/gallery/filters", { query: filter }),
      queryKey: keys.facets(filter),
    }),
  /** The filter's tags whose name holds the search, most used first; keyed under the facets, so the same events refresh it. */
  tags: (filter: FacetFilter, search: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/gallery/tags", { query: { ...filter, search } }),
      queryKey: [...keys.facets(filter), search],
    }),
  /** How many items each page of the gallery holds. */
  pageCounts: (kind: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/gallery/counts", { query: { kind } }),
      queryKey: keys.pageCounts(kind),
    }),
  item: (id: number) =>
    queryOptions({
      queryFn: ({ client }) => readItem(client, id, keys.item(id), keys.detail(id)),
      queryKey: keys.item(id),
    }),
  /** The models that upscale, none while Radiance serves none; it fails while Studio cannot reach it. */
  upscale: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/upscale"),
      queryKey: keys.upscale,
      retry: false,
    }),
  job: (id: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/jobs/{id}", { params: { id: String(id) } }),
      queryKey: keys.job(id),
      select: liveJob,
    }),
  /** The steps a finished job's prompt took, as of its last change, since a retry takes its own. */
  jobHistory: (id: number, at: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/jobs/{id}/history", { params: { id: String(id) } }),
      queryKey: keys.jobHistory(id, at),
    }),
  me: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/me"),
      queryKey: keys.me,
    }),
  media: (filter: MediaFilter) =>
    infiniteQueryOptions({
      getNextPageParam: nextCursor,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        api.request("GET /api/media", { query: { ...filter, cursor: pageParam } }),
      queryKey: keys.media(filter),
    }),
  /** Radiance's models. While it is out of reach a list already held stays, and one not yet read arrives by itself. */
  models: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/models"),
      queryKey: keys.models,
      retry: untilRadianceAnswers,
    }),
  /** How long each media model usually takes here; it changes slowly, so it is kept for 10 minutes. */
  modelTimes: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/models/times"),
      queryKey: keys.modelTimes,
      staleTime: 10 * 60_000,
    }),
  /** The voices saved to clone again, and the names of Studio's starters not yet saved. */
  savedVoices: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/voices"),
      queryKey: keys.savedVoices,
    }),
  /** The library voices Radiance offers an audio model. */
  voices: (model: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/audio/voices", { query: { model } }),
      queryKey: ["voices", model],
    }),
  notifications: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/push/preferences"),
      queryKey: keys.notifications,
    }),
  preferences: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/preferences"),
      queryKey: keys.preferences,
    }),
  pushDevices: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/push/subscriptions"),
      queryKey: keys.pushDevices,
    }),
  queue: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/queue"),
      queryKey: keys.queue,
    }),
  /** Every unfinished or failed job, newest first, a page at a time; a running one's progress is live. */
  queueJobs: () =>
    queryOptions({
      queryFn: async () => {
        const jobs: StoreJob[] = [];
        let cursor: string | undefined;
        do {
          const page = await api.request("GET /api/jobs", {
            query: { cursor, limit: "100", status: queueStatuses.join(",") },
          });
          jobs.push(...(page.items ?? []));
          cursor = page.nextCursor;
        } while (cursor);
        return jobs;
      },
      queryKey: keys.queueJobs,
      select: liveJobs,
    }),
  /** How many items in the filter fall in each day or month. */
  timeline: (filter: TimelineFilter) =>
    queryOptions({
      queryFn: () => api.request("GET /api/gallery/timeline", { query: filter }),
      queryKey: keys.timeline(filter),
    }),
  /** What Radiance serves by kind, with the account's work on each. */
  services: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/services/status"),
      queryKey: keys.services,
    }),
  shares: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/shares/media/{id}", { params: { id: String(id) } }),
      queryKey: keys.shares(id),
    }),
  /** How the sign-in screen asks, which a signed-out browser may read. */
  signIn: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/sign-in"),
      queryKey: keys.signIn,
    }),
  /** An item's upscaled copies, newest first. */
  upscales: (id: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/media/{id}/upscales", { params: { id: String(id) } }),
      queryKey: keys.upscales(id),
      select: (list) => list ?? [],
    }),
  versions: (id: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/media/{id}/versions", { params: { id: String(id) } }),
      queryKey: keys.versions(id),
    }),
  views: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/gallery/views"),
      queryKey: keys.views,
    }),
  /** A clip's loudness across its length, which never changes. */
  waveform: (id: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/media/{id}/waveform", { params: { id: String(id) } }),
      queryKey: keys.waveform(id),
    }),
};
