// Each gallery's choices, remembered per output: the view, sort, facets and tile size; search is not.
// Review keeps its own choices apart. Transient narrowing (Similar, a run) is not remembered.
import { createSignal } from "solid-js";
import type { MediaFilter } from "studio-web/core";
import type { StoreGalleryFilterInput, StoreView } from "studio-web/types";

import { persisted } from "../../lib/persisted";

export type Kind = "image" | "video";
export type Facet = "model" | "lora" | "aspect" | "size" | "origin" | "tag";
export const FACETS: Facet[] = ["model", "lora", "aspect", "size", "origin", "tag"];
export type Sort = "newest" | "oldest" | "liked" | "disliked" | "random" | "variety";
export type DateRange = "" | "today" | "week" | "month" | "year";
export type Length = "any" | "short" | "medium" | "long";

export type Choices = Record<Facet, string[]> & {
  /** all, review, runs, comparisons, uploads, trash, or collection:<id>. */
  view: string;
  q: string;
  sort: Sort;
  /** Fixes the order of the Random and Variety sorts until one is picked again. */
  seed: string;
  date: DateRange;
  rating: "" | "like" | "neutral" | "dislike";
  viewed: "" | "viewed" | "unviewed";
  /** Finished leaves unfinished and failed work tiles out. */
  work: "" | "finished";
  comparison: "" | "compared" | "standalone";
  hidden: boolean;
  originals: boolean;
  length: Length;
  tile: "s" | "m" | "l";
  /** How the Runs view orders its cards. */
  runSort: keyof typeof RUN_SORTS;
  /** The saved view these filters came from, until they change. */
  saved?: string;
};

const fresh = (): Choices => ({
  view: "all",
  q: "",
  sort: "newest",
  seed: "0",
  date: "",
  rating: "",
  viewed: "",
  work: "",
  comparison: "",
  hidden: false,
  originals: false,
  length: "any",
  tile: "m",
  runSort: "newest",
  model: [],
  lora: [],
  aspect: [],
  size: [],
  origin: [],
  tag: [],
});
const [imageChoices, saveImage] = persisted("gallery-image", fresh(), false, ["q"]);
const [videoChoices, saveVideo] = persisted("gallery-video", fresh(), false, ["q"]);
const stores = { image: [imageChoices, saveImage], video: [videoChoices, saveVideo] } as const;
export const choices = (kind: Kind) => stores[kind][0];
/** Changes a choice; changing a filter leaves the saved view it came from. */
export const choose = (kind: Kind, patch: Partial<Choices>) =>
  stores[kind][1]({
    ...("saved" in patch ||
    "view" in patch ||
    "sort" in patch ||
    "tile" in patch ||
    "runSort" in patch
      ? {}
      : { saved: undefined }),
    ...("sort" in patch ? { seed: String(Math.floor(Math.random() * 2 ** 31)) } : {}),
    ...patch,
  });
export const clearFilters = (kind: Kind) =>
  choose(kind, {
    q: "",
    date: "",
    rating: "",
    viewed: "",
    work: "",
    comparison: "",
    hidden: false,
    originals: false,
    length: "any",
    model: [],
    lora: [],
    aspect: [],
    size: [],
    origin: [],
    tag: [],
    saved: undefined,
  });

/** How alike Similar's results must be, remembered for the next Similar. */
export const STRICTNESS = { close: "Close", similar: "Similar", loose: "Loose" } as const;
export const SIMILAR_LABELS = {
  close: "Close to",
  similar: "Similar to",
  loose: "Loosely Like",
} as const;
export type Strictness = keyof typeof STRICTNESS;
const [similarity, saveSimilarity] = persisted("similar", { strictness: "similar" as Strictness });
export const strictness = () => similarity.strictness;
export const setStrictness = (strictness: Strictness) => saveSimilarity({ strictness });

/** Similar and run narrowing: kept in memory only, so a reload or Back to All drops them. */
export type Transient = {
  /** Comma-separated ids, as a link from Chat lists them. */
  ids?: string;
  /** Everything from one chat, or another thread of an origin. */
  thread?: { origin: string[]; ref: string };
  similar?: { id: number; title: string };
  set?: { id: string; title: string };
  /** A date jump: the list starts at that local day (by `until`) and pages newer items in above. */
  jump?: { day: string; until: number; label: string };
};
const [imageTransient, setImageTransient] = createSignal<Transient>({});
const [videoTransient, setVideoTransient] = createSignal<Transient>({});
const transients = {
  image: [imageTransient, setImageTransient],
  video: [videoTransient, setVideoTransient],
} as const;
export const transient = (kind: Kind) => transients[kind][0]();
export const setTransient = (kind: Kind, t: Transient) => transients[kind][1](t);

/** A link's `?ids=` or `?origin=&origin-ref=` narrows the gallery until the chip is removed; true when it did. */
export function narrowFromLink(kind: Kind, search: string) {
  const q = new URLSearchParams(search);
  const ids = q.get("ids"),
    ref = q.get("origin-ref");
  if (!ids && !ref) return false;
  setTransient(kind, ids ? { ids } : { thread: { origin: q.getAll("origin"), ref: ref! } });
  choose(kind, { view: "all" });
  clearFilters(kind);
  return true;
}

export const RANGES: Record<Exclude<DateRange, "">, { label: string; days: number }> = {
  today: { label: "Today", days: 1 },
  week: { label: "Past Week", days: 7 },
  month: { label: "Past Month", days: 30 },
  year: { label: "Past Year", days: 365 },
};
/** Labels for the single-choice filters beside Date. */
export const RUN_SORTS = {
  newest: "Newest First",
  oldest: "Oldest First",
  most: "Most Items",
  fewest: "Fewest Items",
  name: "Name A–Z",
  nameReverse: "Name Z–A",
} as const;
export const RATINGS = { like: "Starred", neutral: "Unrated", dislike: "Hidden" } as const;
export const VIEWED = { unviewed: "Unviewed", viewed: "Viewed" } as const;
export const WORK = { finished: "Finished Only" } as const;
export const COMPARISONS = { compared: "Comparisons", standalone: "Standalone" } as const;
export const LENGTHS: Record<
  Exclude<Length, "any">,
  { label: string; min?: number; max?: number }
> = {
  short: { label: "Up to 5 s", max: 5 },
  medium: { label: "6 to 10 s", min: 5, max: 10 },
  long: { label: "Over 10 s", min: 10 },
};

/** A range's start, to the hour, so the list's query key stays put. */
const since = (d: Exclude<DateRange, "">) =>
  Math.floor((Date.now() - RANGES[d].days * 86_400_000) / 3_600_000) * 3_600_000;

const span = (l: Length): { min?: number; max?: number } => (l === "any" ? {} : LENGTHS[l]);

/** The choices as list query parameters, as studio-web builds them. */
export function filterOf(kind: Kind, c: Choices, t: Transient = {}): MediaFilter {
  const collection = c.view.startsWith("collection:") ? c.view.slice(11) : undefined;
  const f: MediaFilter = {
    kind,
    sort: c.sort,
    seed: c.sort === "random" || c.sort === "variety" ? c.seed : undefined,
    q: c.q.trim() || undefined,
    collection,
    trash: c.view === "trash" ? "1" : undefined,
    review: c.view === "review" ? "pending" : undefined,
    origin: t.thread
      ? t.thread.origin
      : c.view === "uploads"
        ? ["upload", "share"]
        : c.origin.length
          ? c.origin
          : undefined,
    verdict: c.rating || undefined,
    viewed: c.viewed ? String(c.viewed === "viewed") : undefined,
    comparison: c.comparison || undefined,
    "exclude-disliked": c.hidden || c.rating || c.view === "trash" ? undefined : "1",
    originals: c.originals ? "1" : undefined,
    from: c.date ? String(since(c.date)) : undefined,
    "min-duration": kind === "video" ? span(c.length).min?.toString() : undefined,
    "max-duration": kind === "video" ? span(c.length).max?.toString() : undefined,
    similar: t.similar ? String(t.similar.id) : undefined,
    strictness: t.similar ? similarity.strictness : undefined,
    set: t.set?.id,
    until: t.jump ? String(t.jump.until) : undefined,
    "origin-ref": t.thread?.ref,
    ...Object.fromEntries(
      FACETS.filter((k) => k !== "origin" && c[k].length).map((k) => [k, c[k]]),
    ),
  };
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) as MediaFilter;
}

/** How many filters narrow the list, for the Filters button's badge. */
export const activeCount = (c: Choices) =>
  FACETS.reduce((n, k) => n + c[k].length, 0) +
  (c.date ? 1 : 0) +
  (c.rating ? 1 : 0) +
  (c.viewed ? 1 : 0) +
  (c.work ? 1 : 0) +
  (c.comparison ? 1 : 0) +
  (c.hidden ? 1 : 0) +
  (c.originals ? 1 : 0) +
  (c.length !== "any" ? 1 : 0);

/** The current filters in a saved view's stored form. */
export const viewFilters = (kind: Kind, c: Choices): StoreGalleryFilterInput => ({
  kind,
  q: c.q || undefined,
  verdict: c.rating || undefined,
  viewed: c.viewed ? c.viewed === "viewed" : undefined,
  finished: c.work === "finished" || undefined,
  comparison: c.comparison || undefined,
  excludeDisliked: !c.hidden && !c.rating,
  originals: c.originals || undefined,
  models: c.model,
  loras: c.lora,
  aspects: c.aspect,
  sizes: c.size,
  origins: c.origin,
  tags: c.tag,
  from: c.date ? since(c.date) : undefined,
  minDuration: kind === "video" ? span(c.length).min : undefined,
  maxDuration: kind === "video" ? span(c.length).max : undefined,
});
/** Applies a saved view's filters to the gallery. */
export function openView(kind: Kind, view: StoreView) {
  const f = view.filters as StoreGalleryFilterInput;
  const days = f.from ? (Date.now() - f.from) / 86_400_000 : 0;
  clearFilters(kind);
  choose(kind, {
    view: "all",
    saved: view.id,
    q: f.q ?? "",
    rating: (["like", "neutral", "dislike"] as const).find((r) => r === f.verdict) ?? "",
    viewed: f.viewed == null ? "" : f.viewed ? "viewed" : "unviewed",
    work: f.finished ? "finished" : "",
    comparison: f.comparison === "compared" || f.comparison === "standalone" ? f.comparison : "",
    hidden: f.excludeDisliked === false && !f.verdict,
    originals: !!f.originals,
    model: f.models ?? [],
    lora: f.loras ?? [],
    aspect: f.aspects ?? [],
    size: f.sizes ?? [],
    origin: f.origins ?? [],
    tag: f.tags ?? [],
    length:
      (Object.keys(LENGTHS) as (keyof typeof LENGTHS)[]).find(
        (k) => LENGTHS[k].min === f.minDuration && LENGTHS[k].max === f.maxDuration,
      ) ?? "any",
    date: !days ? "" : days <= 1.5 ? "today" : days <= 8 ? "week" : days <= 31 ? "month" : "year",
  });
}

/** The selection: one per output, so switching pages keeps each. */
const [imageSelection, setImageSelection] = createSignal<ReadonlySet<number>>(new Set());
const [videoSelection, setVideoSelection] = createSignal<ReadonlySet<number>>(new Set());
const [imageSelecting, setImageSelecting] = createSignal(false);
const [videoSelecting, setVideoSelecting] = createSignal(false);
const selections = {
  image: [imageSelection, setImageSelection],
  video: [videoSelection, setVideoSelection],
} as const;
const modes = {
  image: [imageSelecting, setImageSelecting],
  video: [videoSelecting, setVideoSelecting],
} as const;
export const selection = (kind: Kind) => selections[kind][0]();
export const setSelection = (kind: Kind, ids: Iterable<number>) =>
  selections[kind][1](new Set(ids));
export const selecting = (kind: Kind) => modes[kind][0]();
export function setSelecting(kind: Kind, on: boolean) {
  modes[kind][1](on);
  if (!on) setSelection(kind, []);
}
export function toggleSelected(kind: Kind, id: number) {
  const next = new Set(selection(kind));
  if (!next.delete(id)) next.add(id);
  setSelection(kind, next);
}
