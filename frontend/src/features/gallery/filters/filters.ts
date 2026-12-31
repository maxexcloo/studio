// The gallery's filter labels, its choices as list query parameters, and saved views' stored form.
import {
  GALLERY_LENGTHS,
  type StoreGalleryFilterInput,
  type StoreMedia,
  type StoreView,
} from "../../../api/types.gen";
import {
  choices,
  choose,
  FACETS,
  galleryOf,
  narrowedWithEntry,
  outputOf,
  setTransient,
  showAll,
  SORTS,
  transient,
  type Choices,
  type DateRange,
  type Facet,
  type Kind,
  type Length,
  type Scope,
  type Transient,
} from "../../../app/gallery/gallery-state";
import { type MediaFilter, VIDEO_AUDIO } from "../../../data/cache/queries";
import { chatOf, comparisonOf, ofChats } from "../../items/facts/stands-for";
import { viewIsOrigin, viewIsRating } from "./defaults";

export const RANGES: Record<Exclude<DateRange, "">, { label: string; days: number }> = {
  today: { label: "Past Day", days: 1 },
  week: { label: "Past Week", days: 7 },
  month: { label: "Past Month", days: 30 },
  year: { label: "Past Year", days: 365 },
};
export const VIEWED = { unviewed: "Unviewed", viewed: "Viewed" } as const;
export const COMPARISONS = { compared: "Compared", standalone: "Standalone" } as const;
const LENGTH_LABELS: Record<Exclude<Length, "any">, string> = {
  short: "Under 6 s",
  medium: "6 to 11 s",
  long: "11 to 19 s",
  extended: "More Than 19 s",
};
/** Each length as the server bounds it, none where it says 0. */
export const LENGTHS = Object.fromEntries(
  GALLERY_LENGTHS.map(({ id, min, max }) => [
    id,
    { label: LENGTH_LABELS[id], min: min || undefined, max: max || undefined },
  ]),
) as Record<Exclude<Length, "any">, { label: string; min?: number; max?: number }>;

/** Each facet as saved views and the counts name it. */
export const STORED = {
  aspect: "aspects",
  character: "characters",
  family: "families",
  lora: "loras",
  model: "models",
  origin: "origins",
  size: "sizes",
  tag: "tags",
} as const satisfies Record<Facet, string>;

/** A range's start, to the hour, so the list's query key stays put. */
const since = (d: Exclude<DateRange, "">) =>
  Math.floor((Date.now() - RANGES[d].days * 86_400_000) / 3_600_000) * 3_600_000;

const span = (l: Length): { min?: number; max?: number } => (l === "any" ? {} : LENGTHS[l]);

const LOADED = Date.now();
/** What a sort keeps its order by; Best First ranks afresh, with what has arrived, on each load. */
const seedOf = (c: Choices) =>
  c.sort === "shuffle" ? c.seed : c.sort === "best" ? `${c.seed}.${LOADED}` : undefined;

/** The choices as list query parameters, as the data layer builds them. */
export function filterOf(scope: Scope, c: Choices, t: Transient = {}): MediaFilter {
  const discards = scope === "discards";
  const kind = discards
    ? c.view === "all"
      ? undefined
      : c.view
    : scope === "video"
      ? outputOf(c, t) || VIDEO_AUDIO
      : scope;
  const timed = discards ? kind === "video" : scope === "video";
  // Review narrowed to what a view listed keeps to that view.
  const view = t.within?.view ?? c.view;
  const collection = view.startsWith("collection:") ? view.slice(11) : undefined;
  const f: MediaFilter = {
    kind,
    discards: discards ? "1" : undefined,
    sort: c.sort,
    seed: seedOf(c),
    q: (c.view === "review" ? t.within?.q : c.q.trim()) || undefined,
    collection,
    review: c.view === "review" ? "pending" : c.view === "archived" ? "archived" : undefined,
    // Imported and Uploads narrow by Origin among what they hold.
    imported: view === "imported" && !t.thread ? "1" : undefined,
    uploads: view === "uploads" && !t.thread ? "1" : undefined,
    origin: t.thread
      ? t.thread.origin
      : viewIsOrigin({ view })
        ? [view]
        : c.origin.length
          ? c.origin
          : undefined,
    verdict: view === "liked" ? "star" : view === "disliked" ? "hide" : c.rating || undefined,
    viewed: c.viewed ? String(c.viewed === "viewed") : undefined,
    comparison: c.comparison || undefined,
    originals: c.originals ? "1" : undefined,
    upscales: kind === "image" && c.upscales ? "1" : undefined,
    folded: c.view === "runs" ? "1" : undefined,
    chats: c.view === "chats" ? "1" : undefined,
    comparisons: c.view === "comparisons" ? "1" : undefined,
    from:
      t.jump && c.sort === "oldest"
        ? String(Math.max(t.jump.from, c.date ? since(c.date) : 0))
        : c.date
          ? String(since(c.date))
          : undefined,
    "min-duration": timed ? span(c.length).min?.toString() : undefined,
    "max-duration": timed ? span(c.length).max?.toString() : undefined,
    set: t.set ? String(t.set.id) : undefined,
    similar: t.similar?.ids.map(String),
    strictness: t.similar && c.similar !== "similar" ? c.similar : undefined,
    until: t.jump && c.sort === "newest" ? String(t.jump.until) : undefined,
    "origin-ref": t.thread?.ref,
    ...Object.fromEntries(
      FACETS.filter((k) => k !== "origin" && c[k].length).map((k) => [k, c[k]]),
    ),
  };
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) as MediaFilter;
}

/** The list query for the gallery as it stands: its choices and any narrowing. */
export const listFilter = (kind: Scope) => filterOf(kind, choices(kind), transient(kind));

/** The items a folded run, chat or comparison deals out, filtered and sorted as the gallery is. */
export const pileFilter = (m: StoreMedia) => {
  const kind = galleryOf(m.kind);
  const all = { ...choices(kind), view: "all" };
  // A tile stands for the items of its own kind.
  const own = { kind: m.kind };
  if (comparisonOf(m))
    return { ...filterOf(kind, all), ...own, "comparison-id": String(m.comparisonId) };
  const narrowing = ofChats(m) ? { thread: chatOf(m) } : { set: { id: m.setId!, title: "" } };
  return { ...filterOf(kind, all, narrowing), ...own };
};

/** The Rating filter in force: none in View › Liked or Disliked, which are ratings already. */
export const ratingOf = (c: Choices) => (viewIsRating(c) ? "" : c.rating);

/** How many filters narrow the list, for the Filters button's badge. */
export const activeCount = (c: Choices) =>
  FACETS.reduce((n, k) => n + (k === "origin" && viewIsOrigin(c) ? 0 : c[k].length), 0) +
  (c.date ? 1 : 0) +
  (ratingOf(c) ? 1 : 0) +
  (c.viewed ? 1 : 0) +
  (c.comparison ? 1 : 0) +
  (c.originals ? 1 : 0) +
  (c.length !== "any" ? 1 : 0);

/** Whether filters, a search, or a run, thread, link or Similar narrow the list. */
export const narrowed = (kind: Scope) =>
  !!activeCount(choices(kind)) || !!choices(kind).q.trim() || narrowedWithEntry(kind);

/** The current view, filters and sort in a saved view's stored form; Review, a deck, is never saved. */
export const viewFilters = (kind: Kind, c: Choices): StoreGalleryFilterInput => ({
  kind: kind === "video" ? c.output || VIDEO_AUDIO : kind,
  collection: c.view.startsWith("collection:") ? c.view.slice(11) : undefined,
  review: c.view === "archived" ? "archived" : undefined,
  chats: c.view === "chats" || undefined,
  comparisons: c.view === "comparisons" || undefined,
  folded: c.view === "runs" || undefined,
  q: c.q || undefined,
  verdict: c.view === "liked" ? "star" : c.view === "disliked" ? "hide" : c.rating || undefined,
  viewed: c.viewed ? c.viewed === "viewed" : undefined,
  comparison: c.comparison || undefined,
  originals: c.originals || undefined,
  ...Object.fromEntries(FACETS.map((k) => [STORED[k], c[k]])),
  imported: c.view === "imported" || undefined,
  uploads: c.view === "uploads" || undefined,
  ...(viewIsOrigin(c) && { origins: [c.view] }),
  days: c.date ? RANGES[c.date].days : undefined,
  sort: c.sort === "newest" ? undefined : c.sort,
  minDuration: kind === "video" ? span(c.length).min : undefined,
  maxDuration: kind === "video" ? span(c.length).max : undefined,
});
/** The gallery view a saved view opens on; Dream, Liked and the like are stored as filters of All. */
const viewOf = (f: StoreGalleryFilterInput) => {
  if (f.collection) return `collection:${f.collection}`;
  if (f.review === "archived") return "archived";
  if (f.chats) return "chats";
  if (f.comparisons) return "comparisons";
  if (f.folded) return "runs";
  return f.uploads ? "uploads" : f.imported ? "imported" : "all";
};
/** Applies a saved view's own view, filters and sort to the gallery. */
export function openView(kind: Kind, view: StoreView) {
  const f = view.filters as StoreGalleryFilterInput;
  setTransient(kind, {});
  showAll(kind);
  choose(kind, {
    view: viewOf(f),
    output: kind === "video" && (f.kind === "video" || f.kind === "audio") ? f.kind : "",
    saved: view.id,
    sort: SORTS.flat().find((s) => s.value === f.sort)?.value ?? "newest",
    q: f.q ?? "",
    rating: (["star", "neutral", "hide"] as const).find((r) => r === f.verdict) ?? "",
    viewed: f.viewed == null ? "" : f.viewed ? "viewed" : "unviewed",
    comparison: f.comparison === "compared" || f.comparison === "standalone" ? f.comparison : "",
    originals: !!f.originals,
    ...Object.fromEntries(FACETS.map((k) => [k, f[STORED[k]] ?? []])),
    length:
      (Object.keys(LENGTHS) as (keyof typeof LENGTHS)[]).find(
        (k) => LENGTHS[k].min === f.minDuration && LENGTHS[k].max === f.maxDuration,
      ) ?? "any",
    date:
      (Object.keys(RANGES) as (keyof typeof RANGES)[]).find((k) => RANGES[k].days === f.days) ?? "",
  });
}
