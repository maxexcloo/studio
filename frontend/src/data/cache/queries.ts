// Query keys and options for the core routes. Events keep these fresh, so none goes stale on a
// timer; each root key is owned by one event handler in cache/events.ts.
import { api, restarting, StudioError } from "../../api/client.ts";
import type { StoreJob, StudioRoutes } from "../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "./options.ts";

export type MediaFilter = Omit<StudioRoutes["GET /api/media"]["query"], "cursor" | "limit">;
export type FacetFilter = StudioRoutes["GET /api/gallery/filters"]["query"];
export type TimelineFilter = StudioRoutes["GET /api/gallery/timeline"]["query"];
export type SetFilter = Omit<StudioRoutes["GET /api/sets"]["query"], "cursor" | "limit">;
export type Page<T> = { items: T[] | null; nextCursor?: string };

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
  failedJobs: ["failed-jobs"],
  item: (id: number) => ["item", id],
  items: ["item"],
  job: (id: number) => ["job", id],
  jobHistory: (id: number, at: number) => ["job-history", id, at],
  /** Each read of several jobs as they stand, by the first job of each. */
  jobBatches: ["jobs-batch"],
  /** A group's first job, which names the group. */
  jobGroup: (group: number) => ["job-group", group],
  me: ["me"],
  media: (filter: MediaFilter) => ["media", filter],
  mediaLists: ["media"],
  models: ["models"],
  modelTimes: ["model-times"],
  notifications: ["notifications"],
  /** A running job's latest partial image of each output, in output order. */
  previews: (job: number) => ["previews", job],
  previewLists: ["previews"],
  queue: ["queue"],
  /** The jobs the queue lists: waiting, running, stopping and failed ones not cleared. */
  queueJobs: ["queue-jobs"],
  preferences: ["preferences"],
  pushDevices: ["push-devices"],
  services: ["services"],
  sets: ["sets"],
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

const nextCursor = <T>(page: Page<T>) => page.nextCursor;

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
      queryKey: [...keys.sets, "all", filter],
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
      queryFn: () => api.request("GET /api/media/{id}", { params: { id: String(id) } }),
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
  /** Failed jobs, newest first, for retrying or clearing them together. */
  failedJobs: () =>
    infiniteQueryOptions({
      getNextPageParam: nextCursor,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        api.request("GET /api/jobs", { query: { cursor: pageParam, status: "failed" } }),
      queryKey: keys.failedJobs,
    }),
  item: (id: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/media/{id}", { params: { id: String(id) } }),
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
    }),
  /** The steps a finished job's prompt took, as of its last change, since a retry takes its own. */
  jobHistory: (id: number, at: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/jobs/{id}/history", { params: { id: String(id) } }),
      queryKey: keys.jobHistory(id, at),
    }),
  /** A group's first job; a group has no name of its own, so its first run names it. */
  jobGroup: (group: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/jobs", { query: { group: String(group), limit: "1" } }),
      queryKey: keys.jobGroup(group),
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
  /**
   * Radiance's models. While Radiance is out of reach or starting (a 424 or a restart's answer) the
   * read is tried again for as long as it takes, waiting longer each time, so a list already held
   * stays and one not yet read arrives by itself.
   */
  models: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/models"),
      queryKey: keys.models,
      retry: (failures, error) =>
        error instanceof StudioError &&
        (error.status === 424 ||
          (error.status >= 500 && (failures < 2 || restarting.has(error.status)))),
    }),
  /** How long each media model usually takes here; it changes slowly, so it is kept for 10 minutes. */
  modelTimes: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/models/times"),
      queryKey: keys.modelTimes,
      staleTime: 10 * 60_000,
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
  /** Every unfinished or failed job, newest first, a page at a time. */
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
