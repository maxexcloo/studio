// Query keys and options for the core routes. Events keep these fresh, so none goes stale on a
// timer; each root key is owned by one event handler in cache/events.ts.
import { api } from "../../api/client.ts";
import type { StoreJob, StudioRoutes } from "../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "./options.ts";

export type MediaFilter = Omit<StudioRoutes["GET /api/media"]["query"], "cursor" | "limit">;
export type FacetFilter = StudioRoutes["GET /api/gallery/filters"]["query"];
export type TimelineFilter = StudioRoutes["GET /api/gallery/timeline"]["query"];
export type SetFilter = Omit<StudioRoutes["GET /api/sets"]["query"], "cursor" | "limit">;
export type Page<T> = { items: T[] | null; nextCursor?: string };

export const keys = {
  admin: ["admin"],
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
  /** A group's first job, which names the group. */
  jobGroup: (group: number) => ["job-group", group],
  me: ["me"],
  media: (filter: MediaFilter) => ["media", filter],
  mediaLists: ["media"],
  models: ["models"],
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
  shares: (id: number) => ["item", id, "shares"],
  signIn: ["sign-in"],
  versions: (id: number) => ["item", id, "versions"],
  views: ["views"],
} as const;

/** The job statuses the queue lists. */
export const queueStatuses = ["queued", "running", "cancelling", "failed"];

const nextCursor = <T>(page: Page<T>) => page.nextCursor;

export const queries = {
  admin: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/admin", { signal }),
      queryKey: keys.admin,
    }),
  /** Every set a filter keeps, read 100 at a time, for counts that mustn't depend on paging. */
  allSets: (filter: SetFilter) =>
    queryOptions({
      queryFn: async ({ signal }) => {
        const read = (cursor?: string) =>
          api.request("GET /api/sets", { query: { ...filter, cursor, limit: "100" }, signal });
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
      queryFn: ({ signal }) => api.request("GET /api/gallery/collections", { signal }),
      queryKey: keys.collections,
    }),
  deployment: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/settings/deployment", { signal }),
      queryKey: keys.deployment,
    }),
  /** The results that took an item as a reference without being made from it. */
  derived: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/media/{id}/derived", { params: { id: String(id) }, signal }),
      queryKey: keys.derived(id),
    }),
  /** An item's original file and timing, which only the item's own read carries. */
  detail: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/media/{id}", { params: { id: String(id) }, signal }),
      queryKey: keys.detail(id),
      select: ({ fileName, fileSize, timing }) => ({ fileName, fileSize, timing }),
    }),
  /** How many items in the filter carry each facet value. */
  facets: (filter: FacetFilter) =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/gallery/filters", { query: filter, signal }),
      queryKey: keys.facets(filter),
    }),
  /** How many items each page of the gallery holds. */
  pageCounts: (kind: "image" | "video") =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/gallery/counts", { query: { kind }, signal }),
      queryKey: keys.pageCounts(kind),
    }),
  /** Failed jobs, newest first, for retrying or clearing them together. */
  failedJobs: () =>
    infiniteQueryOptions({
      getNextPageParam: nextCursor,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/jobs", { query: { cursor: pageParam, status: "failed" }, signal }),
      queryKey: keys.failedJobs,
    }),
  item: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/media/{id}", { params: { id: String(id) }, signal }),
      queryKey: keys.item(id),
    }),
  /** The models that upscale, none while Radiance serves none; it fails while Studio cannot reach it. */
  upscale: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/upscale", { signal }),
      queryKey: keys.upscale,
      retry: false,
    }),
  job: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/jobs/{id}", { params: { id: String(id) }, signal }),
      queryKey: keys.job(id),
    }),
  /** A group's first job; a group has no name of its own, so its first run names it. */
  jobGroup: (group: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/jobs", { query: { group: String(group), limit: "1" }, signal }),
      queryKey: keys.jobGroup(group),
    }),
  me: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/me", { signal }),
      queryKey: keys.me,
    }),
  media: (filter: MediaFilter) =>
    infiniteQueryOptions({
      getNextPageParam: nextCursor,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/media", { query: { ...filter, cursor: pageParam }, signal }),
      queryKey: keys.media(filter),
    }),
  models: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/models", { signal }),
      queryKey: keys.models,
    }),
  notifications: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/push/preferences", { signal }),
      queryKey: keys.notifications,
    }),
  preferences: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/preferences", { signal }),
      queryKey: keys.preferences,
    }),
  pushDevices: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/push/subscriptions", { signal }),
      queryKey: keys.pushDevices,
    }),
  queue: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/queue", { signal }),
      queryKey: keys.queue,
    }),
  /** Every unfinished or failed job, newest first, a page at a time. */
  queueJobs: () =>
    queryOptions({
      queryFn: async ({ signal }) => {
        const jobs: StoreJob[] = [];
        let cursor: string | undefined;
        do {
          const page = await api.request("GET /api/jobs", {
            query: { cursor, limit: "100", status: queueStatuses.join(",") },
            signal,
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
      queryFn: ({ signal }) => api.request("GET /api/gallery/timeline", { query: filter, signal }),
      queryKey: keys.timeline(filter),
    }),
  /** What Radiance serves by kind, with the account's work on each. */
  services: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/services/status", { signal }),
      queryKey: keys.services,
    }),
  /** Sets of the items a filter keeps, in its set order (newest, most, name and so on). */
  sets: (filter: SetFilter = {}) =>
    infiniteQueryOptions({
      getNextPageParam: nextCursor,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/sets", { query: { ...filter, cursor: pageParam }, signal }),
      queryKey: [...keys.sets, filter],
    }),
  shares: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/shares/media/{id}", { params: { id: String(id) }, signal }),
      queryKey: keys.shares(id),
    }),
  /** How the sign-in screen asks, which a signed-out browser may read. */
  signIn: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/sign-in", { signal }),
      queryKey: keys.signIn,
    }),
  versions: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/media/{id}/versions", { params: { id: String(id) }, signal }),
      queryKey: keys.versions(id),
    }),
  views: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/gallery/views", { signal }),
      queryKey: keys.views,
    }),
};
