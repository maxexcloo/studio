// Each gallery's choices, remembered per output: the view, sort, facets and tile size; search is not.
// Review keeps its own filters and sort apart. Transient narrowing (a run) is not remembered.
import { createSignal } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";
import type { Page } from "../shell/pages";

/** Each kind's gallery page. */
export const GALLERIES = { image: "/images", video: "/videos", audio: "/audio" } as const;
export type Kind = keyof typeof GALLERIES;
const KINDS = Object.keys(GALLERIES) as Kind[];
/** A kind's gallery page. */
export const galleryPage = (kind: Kind) => GALLERIES[kind].slice(1) as Page;
/** The kind whose gallery page is at `path`. */
export const kindAt = (path: string) => KINDS.find((k) => GALLERIES[k] === path);
export type Facet = "model" | "lora" | "aspect" | "size" | "origin" | "tag";
export const FACETS: Facet[] = ["model", "lora", "aspect", "size", "origin", "tag"];
export type Sort = "newest" | "oldest" | "starred" | "shuffle";
export type DateRange = "" | "today" | "week" | "month" | "year";
export type Length = "any" | "short" | "medium" | "long";

export type Choices = Record<Facet, string[]> & {
  /** all, comparisons, dream, review, runs, uploads, or collection:<id>. */
  view: string;
  q: string;
  sort: Sort;
  /** Fixes the order of the Shuffle sort until one is picked again. */
  seed: string;
  date: DateRange;
  rating: "" | "star" | "neutral" | "hide";
  viewed: "" | "viewed" | "unviewed";
  comparison: "" | "compared" | "standalone";
  originals: boolean;
  length: Length;
  /** Columns across the grid: [phone, desktop]. */
  columns: [number, number];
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
  comparison: "",
  originals: false,
  length: "any",
  columns: [2, 5],
  runSort: "newest",
  model: [],
  lora: [],
  aspect: [],
  size: [],
  origin: [],
  tag: [],
});
/** One value per kind, made by `make`. */
export const perKind = <T>(make: (kind: Kind) => T) =>
  Object.fromEntries(KINDS.map((k) => [k, make(k)])) as Record<Kind, T>;
const stores = perKind((k) => persisted(`gallery-${k}`, fresh(), false, ["q"]));
// Review deals unrated items unless another rating is chosen to look at again.
const reviewing = (): Choices => ({
  ...fresh(),
  view: "review",
  rating: "neutral",
  viewed: "unviewed",
});
const reviews = perKind((k) => persisted(`gallery-review-${k}`, reviewing(), false, ["q"]));
const inReview = (kind: Kind) => stores[kind][0].view === "review";
/** The page's choices; Review's filters and sort are kept apart, starting at Unviewed. */
export const choices = (kind: Kind) => (inReview(kind) ? reviews[kind][0] : stores[kind][0]);
/** Changes a choice; changing a filter leaves the saved view it came from. A change of view goes to the main choices. */
export const choose = (kind: Kind, patch: Partial<Choices>) =>
  (inReview(kind) && !("view" in patch) ? reviews[kind][1] : stores[kind][1])({
    ...("saved" in patch ||
    "view" in patch ||
    "sort" in patch ||
    "columns" in patch ||
    "runSort" in patch
      ? {}
      : { saved: undefined }),
    ...("sort" in patch ? { seed: String(Math.floor(Math.random() * 2 ** 31)) } : {}),
    ...patch,
  });
/** Clears every filter and, unless one is given to keep, the search. */
export const clearFilters = (kind: Kind, q = "") =>
  choose(kind, {
    q,
    date: "",
    rating: "",
    viewed: "",
    comparison: "",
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

/** Run narrowing: kept in memory only, so a reload or Back to All drops them. */
export type Transient = {
  /** Comma-separated ids, as a link from Chat lists them. */
  ids?: string;
  /** Everything from one chat, or another thread of an origin. */
  thread?: { origin: string[]; ref: string };
  set?: { id: number; title: string };
  /** The items that look most like this one, closest first. */
  similar?: { id: number; title: string };
  /** A date jump: the list starts at that local day (by `until`) and pages newer items in above. */
  jump?: { day: string; until: number; label: string };
};
const transients = perKind(() => createSignal<Transient>({}));
export const transient = (kind: Kind) => transients[kind][0]();
/** Sets the narrowing; a key set to undefined, as a removed chip leaves, drops out so none counts as narrowing. */
export const setTransient = (kind: Kind, t: Transient) =>
  transients[kind][1](Object.fromEntries(Object.entries(t).filter(([, v]) => v)) as Transient);
/** Shows the items that look most like `m`, closest first, until the chip is removed. */
export function showSimilar(m: StoreMedia) {
  const kind = m.kind as Kind;
  setTransient(kind, { similar: { id: m.id, title: m.title || "This Item" } });
  choose(kind, { view: "all" });
  clearFilters(kind);
}
/** Opens the plain list narrowed by `t`, as a run's or a chat's results, until its chip is removed. */
export function narrow(kind: Kind, t: Transient) {
  choose(kind, { view: "all" });
  clearFilters(kind);
  setTransient(kind, t);
}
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

/** Labels for the single-choice filters beside Date. */
export const RUN_SORTS = {
  newest: "Newest First",
  oldest: "Oldest First",
  most: "Most Items",
  fewest: "Fewest Items",
  name: "Name A–Z",
  nameReverse: "Name Z–A",
} as const;
/** The grid's column range: [phone, desktop], each [fewest, most]. */
const COLUMN_RANGE = [
  [1, 4],
  [2, 8],
] as const;
/** The column range on this device. */
export const columnRange = () => COLUMN_RANGE[desktop() ? 1 : 0];
/** The grid's columns on this device. */
export const columnsOf = (c: Choices) =>
  Math.min(columnRange()[1], Math.max(columnRange()[0], c.columns[desktop() ? 1 : 0]));
/** Sets the grid's columns on this device, within its range. */
export function setColumns(kind: Kind, n: number) {
  const [min, max] = columnRange();
  const columns = [...choices(kind).columns] as Choices["columns"];
  columns[desktop() ? 1 : 0] = Math.min(max, Math.max(min, n));
  choose(kind, { columns });
}
