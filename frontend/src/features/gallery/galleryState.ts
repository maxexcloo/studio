// What the gallery shows: its output (the route), a view, a search, filters and an order, as one
// `GET /api/media` filter. Saved views store the same choices as a gallery filter.
import type { MediaFilter } from "studio-web";
import type { StoreGalleryFilterInput } from "studio-web/types";

export type Kind = "image" | "video";

/** Facets take several values; an item matching any one of a facet's values matches. */
export const facets = ["aspects", "loras", "models", "origins", "sizes", "tags"] as const;
export type Facet = (typeof facets)[number];
const facetParams = {
  aspects: "aspect",
  loras: "lora",
  models: "model",
  origins: "origin",
  sizes: "size",
  tags: "tag",
} as const satisfies Record<Facet, keyof MediaFilter>;

/** How many days back from the start of today each date filter reaches. */
const dateDays = { day: 0, week: 7, month: 30, year: 365 };
export type DateFilter = "" | keyof typeof dateDays;

export type GalleryFilters = Record<Facet, string[]> & {
  comparison: "" | "compared" | "standalone";
  date: DateFilter;
  favourite: boolean;
  originals: boolean;
  /** Disliked items show only under Disliked; All leaves them out. */
  rating: "" | "dislike" | "like" | "neutral";
  viewed: "" | "unviewed" | "viewed";
  /** Finished leaves unfinished and failed work tiles out; the server never sees it. */
  work: "" | "finished";
};

export const emptyFilters: GalleryFilters = {
  aspects: [],
  comparison: "",
  date: "",
  favourite: false,
  loras: [],
  models: [],
  origins: [],
  originals: false,
  rating: "",
  sizes: [],
  tags: [],
  viewed: "",
  work: "",
};

export const sortLabels = {
  newest: "Newest First",
  oldest: "Oldest First",
  liked: "Liked First",
  disliked: "Disliked First",
  random: "Random",
  variety: "Variety",
};
export type Sort = keyof typeof sortLabels;
export const sortGroups = [
  { newest: sortLabels.newest, oldest: sortLabels.oldest },
  { liked: sortLabels.liked, disliked: sortLabels.disliked },
  { random: sortLabels.random, variety: sortLabels.variety },
];
/** Random and Variety keep one order for the session, so paging and returning agree. */
const shuffleSeed = String(Math.floor(Math.random() * 2 ** 31));

export type Strictness = "close" | "loose" | "similar";

/** An origin and the reference within it that names one thread, such as a chat. */
export type Thread = { origin: string; ref: string };

/** Choices that last only while shown, held in history so Back leaves them. */
export interface Transient {
  /** Arrived from another mode's tab: the gallery opens without its search and filters. */
  home?: boolean;
  /** A hand-picked collection. */
  collection?: string;
  /** The list view, Trash or Uploads, an item opened from: it stays listed under its viewer. */
  list?: "trash" | "uploads";
  /** A caption tag's search, from Details. */
  q?: string;
  /** A set shown alone. */
  set?: string;
  /** Items like this one. */
  similar?: string;
  /** One chat's, MCP conversation's, Dream project's or comparison's results. */
  thread?: Thread;
  /** The date scrubber's jump: items made before this instant, with newer ones above. */
  until?: number;
}

/** What a saved view or a built-in view sets. */
export type ShownChoice = Pick<GalleryChoice, "filters" | "query" | "sort" | "uploads">;

export interface GalleryChoice {
  filters: GalleryFilters;
  kind: Kind;
  query: string;
  sort: Sort;
  strictness: Strictness;
  transient: Transient;
  /** Trash and Uploads, which their routes show. */
  trash: boolean;
  uploads: boolean;
}

const startOfDays = (days: number) => {
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - days);
  return since.getTime();
};

/** The filters as a list filter, without the view, search or order. */
function filterParams(filters: GalleryFilters): MediaFilter {
  const filter: MediaFilter = {};
  for (const facet of facets)
    if (filters[facet].length) filter[facetParams[facet]] = filters[facet];
  if (filters.comparison) filter.comparison = filters.comparison;
  if (filters.date) filter.from = String(startOfDays(dateDays[filters.date]));
  if (filters.favourite) filter.favourite = "true";
  if (filters.originals) filter.originals = "true";
  // All leaves disliked items out; the Disliked rating shows them.
  if (filters.rating) filter.verdict = filters.rating;
  else filter["exclude-disliked"] = "true";
  if (filters.viewed) filter.viewed = String(filters.viewed === "viewed");
  return filter;
}

/** The origins Uploads lists; the gallery leaves them out unless asked for them. */
const uploadOrigins = ["upload", "share"];

/** The list filter; only set keys appear, so equal choices share one cached list. */
export function filterOf({
  filters,
  kind,
  query,
  sort,
  strictness,
  transient,
  trash,
  uploads,
}: GalleryChoice) {
  const filter: MediaFilter = { kind, ...filterParams(filters) };
  if (uploads) filter.origin = uploadOrigins;
  if (trash) filter.trash = "true";
  if (transient.collection) filter.collection = transient.collection;
  if (transient.set) filter.set = transient.set;
  if (transient.thread) {
    filter.origin = [transient.thread.origin];
    filter["origin-ref"] = transient.thread.ref;
  }
  const search = (transient.q ?? query).trim();
  if (search) filter.q = search;
  if (transient.similar) {
    filter.similar = transient.similar;
    filter.strictness = strictness;
  } else if (sort !== "newest") filter.sort = sort;
  if (filter.sort === "random" || filter.sort === "variety") filter.seed = shuffleSeed;
  return filter;
}

/** What a gallery shows on arriving from another mode's tab: no search or filters, its order kept. */
export const homeChoice = (sort: Sort): ShownChoice => ({
  filters: emptyFilters,
  query: "",
  sort,
  uploads: false,
});

/** The list a mode's tab opens, which the header warms as the pointer or focus reaches it. */
export const homeFilter = (kind: Kind, sort: Sort, transient: Transient) =>
  filterOf({ ...homeChoice(sort), kind, strictness: "similar", transient, trash: false });

/** Whether the list runs by date, so it has day sections and a date scrubber. */
export const byDate = ({ sort, transient }: GalleryChoice) =>
  !transient.similar && (sort === "newest" || sort === "oldest");

/** A list filter's summaries (facets, timeline) cover the same items in no order. */
export function summaryFilter(filter: MediaFilter) {
  const {
    seed: _seed,
    similar: _similar,
    sort,
    strictness: _strictness,
    until: _until,
    ...rest
  } = filter;
  return sort === "oldest" ? { ...rest, sort } : rest;
}

const list = (values: string[]) => (values.length ? values : undefined);

/** The choices as a saved view stores them. The date jump and Similar are not kept. */
export function storedFilter({ filters, kind, query, sort, uploads }: GalleryChoice) {
  const filter: StoreGalleryFilterInput = {
    aspects: list(filters.aspects),
    comparison: filters.comparison || undefined,
    excludeDisliked: !filters.rating || undefined,
    favourite: filters.favourite || undefined,
    kind,
    loras: list(filters.loras),
    models: list(filters.models),
    origins: uploads ? uploadOrigins : list(filters.origins),
    originals: filters.originals || undefined,
    q: query.trim() || undefined,
    sizes: list(filters.sizes),
    sort: sort === "newest" ? undefined : sort,
    tags: list(filters.tags),
    verdict: filters.rating || undefined,
    viewed: filters.viewed ? filters.viewed === "viewed" : undefined,
    finished: filters.work === "finished" || undefined,
  };
  return Object.fromEntries(
    Object.entries(filter).filter(([, value]) => value !== undefined),
  ) as StoreGalleryFilterInput;
}

const isSort = (value: unknown): value is Sort => typeof value === "string" && value in sortLabels;
const ratings = ["dislike", "like", "neutral"] as const;

/**
 * A saved view's stored filter as gallery choices. Its date filter was stored as an instant, so
 * it isn't restored as a moving window.
 */
export function choiceOf(stored: StoreGalleryFilterInput): ShownChoice {
  const filters: GalleryFilters = {
    ...emptyFilters,
    aspects: stored.aspects ?? [],
    comparison:
      stored.comparison === "compared" || stored.comparison === "standalone"
        ? stored.comparison
        : "",
    favourite: stored.favourite === true,
    work: stored.finished === true ? "finished" : "",
    loras: stored.loras ?? [],
    models: stored.models ?? [],
    origins: (stored.origins ?? []).filter((origin) => !uploadOrigins.includes(origin)),
    originals: stored.originals === true,
    rating: ratings.find((rating) => rating === stored.verdict) ?? "",
    sizes: stored.sizes ?? [],
    tags: stored.tags ?? [],
    viewed:
      stored.viewed === undefined || stored.viewed === null
        ? ""
        : stored.viewed
          ? "viewed"
          : "unviewed",
  };
  return {
    filters,
    query: stored.q ?? "",
    sort: isSort(stored.sort) ? stored.sort : "newest",
    uploads: stored.origins?.includes("upload") === true,
  };
}

/** Whether any filter narrows the gallery. */
export const filtered = (filters: GalleryFilters) =>
  JSON.stringify(filters) !== JSON.stringify(emptyFilters);

/** Whether filters, or Similar, a run, a thread or a collection shown alone, narrow the list. */
export const narrows = ({ filters, transient }: GalleryChoice) =>
  filtered(filters) ||
  Boolean(transient.similar || transient.set || transient.collection || transient.thread);
