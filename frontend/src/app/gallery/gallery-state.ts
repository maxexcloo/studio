import { createEffect, createSignal, onCleanup } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
// Each gallery's choices, remembered per output: the view, sort, facets and tile size; search is not.
// Review keeps its own filters and sort apart. Transient narrowing (a run) is not remembered.
import { onAccountReset } from "../../lib/saved/account-reset";
import { persisted } from "../../lib/saved/persisted";
import { type Columns, columnsOn, withColumns } from "../../lib/screen/columns";
import { ios } from "../../lib/screen/viewport";
import type { Layout } from "../../ui/media/tile-view";
import type { SortChoice } from "../../ui/menus/sort-menu";
import type { Page } from "../pages/pages";
import { hasView, linkTarget } from "./gallery-link";

/** Each kind's gallery page. */
export const GALLERIES = { image: "/images", video: "/videos", audio: "/audio" } as const;
export type Kind = keyof typeof GALLERIES;
const KINDS = Object.keys(GALLERIES) as Kind[];
/** What a grid keeps its tile size and selection for: a gallery, or Dream's discards. */
export type Scope = Kind | "discards";
export const galleryPage = (kind: Kind) => GALLERIES[kind].slice(1) as Page;
/** The kind whose gallery page is at `path`. */
export const kindAt = (path: string) => KINDS.find((k) => GALLERIES[k] === path);
export const FACETS = [
  "model",
  "family",
  "lora",
  "character",
  "aspect",
  "size",
  "origin",
  "tag",
] as const;
export type Facet = (typeof FACETS)[number];
export type Sort = "newest" | "oldest" | "starred" | "best" | "shuffle";
export type DateRange = "" | "today" | "week" | "month" | "year";
export type Length = "any" | "short" | "medium" | "long" | "extended";

export type Choices = Record<Facet, string[]> & {
  /** One of `VIEWS` (`gallery-link.ts`), or collection:<id>; Discards' is All or the one kind it lists. */
  view: string;
  q: string;
  sort: Sort;
  /** Fixes the order of Shuffle and Best First until a sort is picked again. */
  seed: string;
  date: DateRange;
  rating: "" | "star" | "neutral" | "hide";
  viewed: "" | "viewed" | "unviewed";
  comparison: "" | "compared" | "standalone";
  originals: boolean;
  /** Lists each upscale as a tile of its own (View › Upscales as Items). */
  upscales: boolean;
  length: Length;
  /** How the grid lays out its tiles (View › Layout). */
  layout: Layout;
  /** Columns across the grid, each device's own. */
  columns: Columns;
  /** How alike Similar's items are. */
  similar: keyof typeof SIMILAR;
  /** The saved view these filters came from, until they change. */
  saved?: string;
  /** The saved view the filters have since moved away from, which Update can still save them to. */
  edited?: string;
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
  upscales: false,
  length: "any",
  layout: "masonry",
  columns: [2],
  similar: "similar",
  model: [],
  family: [],
  lora: [],
  character: [],
  aspect: [],
  size: [],
  origin: [],
  tag: [],
});
/** One value per scope, made by `make`. */
export const perKind = <T>(make: (kind: Scope) => T) =>
  Object.fromEntries([...KINDS, "discards" as const].map((k) => [k, make(k)])) as Record<Scope, T>;
const stores = perKind((k) => persisted(`gallery-${k}`, fresh(), false, ["q"]));
// Review deals unrated items unless another rating is chosen to look at again.
const reviewing = (): Choices => ({
  ...fresh(),
  view: "review",
  rating: "neutral",
  viewed: "unviewed",
});
const reviews = perKind((k) => persisted(`gallery-review-${k}`, reviewing(), false, ["q"]));
const inReview = (kind: Scope) => stores[kind][0].view === "review";
/** Review's remembered choices for `kind`, even while another view is showing. */
export const reviewChoices = (kind: Kind) => reviews[kind][0];
/** The page's choices; Review's filters and sort are kept apart, starting at Unviewed. */
export const choices = (kind: Scope) => (inReview(kind) ? reviews[kind][0] : stores[kind][0]);
const DISPLAY_ONLY = new Set(["columns", "layout", "saved", "edited"]);
/** Changes a choice; changing a filter leaves the saved view it came from. A change of view goes to the main choices. */
export const choose = (kind: Scope, patch: Partial<Choices>) => {
  if (kind !== "discards") {
    const { jump, filtered, ...rest } = transients[kind][0]();
    const keys = Object.keys(patch);
    const moved = !!jump && keys.some((k) => !DISPLAY_ONLY.has(k));
    const refiltered = !!filtered && keys.some((k) => k === "q" || FILTERS.some((f) => f === k));
    if (moved || refiltered)
      setTransient(kind, {
        ...rest,
        jump: moved ? undefined : jump,
        filtered: refiltered ? undefined : filtered,
      });
  }
  (inReview(kind) && !("view" in patch) ? reviews[kind][1] : stores[kind][1])({
    ...("saved" in patch ||
    "view" in patch ||
    "sort" in patch ||
    "columns" in patch ||
    "layout" in patch ||
    "upscales" in patch ||
    "similar" in patch
      ? {}
      : { saved: undefined, edited: choices(kind).saved ?? choices(kind).edited }),
    ...("sort" in patch ? { seed: String(Math.floor(Math.random() * 2 ** 31)) } : {}),
    ...patch,
  });
};
// What a filter can narrow by, so Use Default can put each back as its page starts.
const FILTERS = [
  "date",
  "rating",
  "viewed",
  "comparison",
  "originals",
  "length",
  ...FACETS,
] as const;
/** The filters the page starts with: Review deals unrated, unviewed items; the rest, everything. */
const unfiltered = (kind: Scope) => {
  const start = inReview(kind) ? reviewing() : fresh();
  return Object.fromEntries(FILTERS.map((k) => [k, start[k]])) as Partial<Choices>;
};
/** Puts every filter back as the page starts and, unless one is given to keep, clears the search. */
export const clearFilters = (kind: Scope, q = "") =>
  choose(kind, { q, ...unfiltered(kind), saved: undefined, edited: undefined });
/**
 * Turns the gallery to All with only the filters in `patch`, out of Review, whose own filters it
 * leaves alone. One write, as a second would still read the view the first one left.
 */
export const showAll = (kind: Kind, patch: Partial<Choices> = {}) => {
  const start = fresh();
  stores[kind][1]({
    ...Object.fromEntries(FILTERS.map((k) => [k, start[k]])),
    view: "all",
    q: "",
    saved: undefined,
    edited: undefined,
    ...patch,
  });
};
/** Whether the view is an origin already (Dream, Civitai, Reddit), so Origin neither shows nor counts there. */
export const viewIsOrigin = (c: Pick<Choices, "view">) =>
  c.view === "dream" || c.view === "civitai" || c.view === "reddit";
/** Whether the view is a rating already (Liked, Disliked), so Rating neither shows nor counts there. */
export const viewIsRating = (c: Choices) => c.view === "liked" || c.view === "disliked";
/** How many filters differ from how the page starts, each value of one that holds several counting: the Filters button's badge. */
export const filtersChanged = (kind: Scope) => {
  const start = unfiltered(kind);
  const c = choices(kind);
  // View › Liked and Disliked are ratings already, so Rating neither shows nor counts there.
  const off = (k: (typeof FILTERS)[number]) =>
    (k === "rating" && viewIsRating(c)) || (k === "origin" && viewIsOrigin(c));
  return FILTERS.reduce((n, k) => {
    const value = c[k];
    if (off(k) || String(value) === String(start[k])) return n;
    return n + (Array.isArray(value) ? value.length || 1 : 1);
  }, 0);
};

/** Run narrowing: kept in memory only, so a reload or Back drops it. */
export type Transient = {
  /** Comma-separated ids, as a link from Chat lists them. */
  ids?: string;
  /** Everything from one chat, or another thread of an origin; `from` as a run's. */
  thread?: { origin: string[]; ref: string; title?: string; from?: string };
  /** A run, within `thread` when it is one of a chat's; `from` is the view it was opened from, which Back returns to. */
  set?: { id: number; title: string; from?: string };
  /** The items that look most like these taken together, closest first. */
  similar?: { ids: number[]; title: string };
  /** Review deals only what a collection, search, filters or view listed, as `title` names it. */
  within?: { view: string; q: string; title: string };
  /** The filters or search came with a link, as a model's from Details, until one is changed by hand. */
  filtered?: boolean;
  /** A date jump: the list starts at that local day (before `until` newest first, from `from` oldest first) and pages the rest in above. */
  jump?: { day: string; from: number; until: number };
  /** Review deals only this run or thread; what leaving it puts back. */
  review?: Under;
};
/** The gallery as it was beneath a narrowed Review. */
type Under = {
  view: string;
  /** Review's own filters and sort, which the narrowed Review starts afresh. */
  choices: Choices;
  transient: Transient;
  floor?: number;
  arrived: boolean;
  before?: Choices;
};
const hasNarrowing = (t: Transient) =>
  !!(t.set || t.ids || t.thread || t.similar || t.within || t.filtered);
const transients = perKind(() => createSignal<Transient>({}));
/** The choices each gallery had before a narrowing from elsewhere cleared them. */
const before: Partial<Record<Scope, Choices>> = {};
const arrivals = perKind(() => createSignal(false));
/** Whether the gallery was narrowed from elsewhere, as by a link from Chat or Details: its chips lead with Back. */
export const arrived = (kind: Scope) => arrivals[kind][0]() && narrowedWithEntry(kind);
/** Drops a narrowing made from elsewhere, putting back the choices it cleared. */
export function unnarrow(kind: Scope) {
  const was = before[kind];
  const { review } = transient(kind);
  setTransient(kind, review?.transient ?? {});
  if (!review) {
    if (was) stores[kind][1](was);
    return;
  }
  stores[kind][1]({ view: review.view });
  arrivals[kind][1](review.arrived);
  before[kind] = review.before;
  floors[kind] = review.floor;
}
export const transient = (kind: Scope) => transients[kind][0]();
/** Sets the narrowing; a key set to undefined, as a removed chip leaves, drops out so none counts as narrowing. */
export const setTransient = (kind: Scope, t: Transient) => {
  const kept = Object.fromEntries(Object.entries(t).filter(([, v]) => v)) as Transient;
  const { review } = transient(kind);
  if (!hasNarrowing(kept)) {
    delete kept.review;
    delete before[kind];
    arrivals[kind][1](false);
  }
  // However a narrowed Review is left, Review's own filters come back.
  if (review && !kept.review) reviews[kind][1](review.choices);
  transients[kind][1](kept);
};
/** Whether a narrowing holds a place in history (`memory.ts`). */
export const narrowedWithEntry = (kind: Scope) => hasNarrowing(transient(kind));
const piles = perKind(() => createSignal<StoreMedia>());
/** The folded run or chat each gallery has dealt out in place (View › Runs, View › Chats), until it folds. */
export const pile = (kind: Kind) => piles[kind][0]();
/** Deals `m` out in place, folding any other, or folds the gallery's pile without one. */
export const setPile = (kind: Kind, m?: StoreMedia) => piles[kind][1](m);
/** The depth in history of the entry each gallery's narrowing lives on. */
export const floors: Partial<Record<Scope, number>> = {};
/** The galleries whose narrowing comes with a navigation, and so shares its entry. */
export const riding = new Set<Kind>();
onAccountReset(() => {
  riding.clear();
  for (const kind of Object.keys(transients) as Scope[]) {
    delete before[kind];
    delete floors[kind];
    arrivals[kind][1](false);
    piles[kind][1](undefined);
    transients[kind][1]({});
  }
});
/** The narrowing about to be set shares the entry of a navigation `steps` entries on. */
const ride = (kind: Kind, steps: 0 | 1) => {
  if (narrowedWithEntry(kind)) return;
  before[kind] = { ...stores[kind][0] };
  share(kind, steps);
};
const share = (kind: Kind, steps: 0 | 1) => {
  arrivals[kind][1](true);
  if (ios) return;
  riding.add(kind);
  floors[kind] = (history.state?._depth ?? 0) + steps;
};
/**
 * Narrows `kind`'s gallery with `narrowing` and opens it from another place: the narrowing shares
 * the navigation's entry, so Back returns straight to that place. Made on the gallery itself it
 * takes an entry of its own. Either way Back puts back the choices it cleared.
 */
export function openNarrowed(navigate: (to: string) => void, kind: Kind, narrowing: () => void) {
  if (location.pathname !== GALLERIES[kind]) ride(kind, 1);
  else if (!narrowedWithEntry(kind)) before[kind] = { ...stores[kind][0] };
  narrowing();
  navigate(GALLERIES[kind]);
}
/**
 * Narrows Review to what `t` holds, at its default filters but for `filters`. `steps` is as `ride`'s when it
 * comes with a navigation; made on the gallery itself it takes an entry of its own. Either way Back
 * puts the gallery and Review back as they were.
 */
function narrowReview(kind: Kind, t: Transient, steps?: 0 | 1, filters: Partial<Choices> = {}) {
  const now = transient(kind);
  const under: Under = now.review ?? {
    view: stores[kind][0].view,
    choices: { ...reviews[kind][0] },
    transient: now,
    floor: floors[kind],
    arrived: arrivals[kind][0](),
    before: before[kind],
  };
  // Picking another run within a narrowed Review keeps its entry.
  if (steps !== undefined || !now.review) {
    before[kind] = { ...stores[kind][0], view: under.view };
    if (steps === undefined) arrivals[kind][1](false);
    else share(kind, steps);
  }
  stores[kind][1]({ view: "review" });
  reviews[kind][1]({ ...reviewing(), ...filters });
  setTransient(kind, { ...t, review: steps === undefined ? under : { ...under } });
}
/** Opens Review on one run's or chat's results. */
export function openReview(navigate: (to: string) => void, kind: Kind, t: Transient) {
  narrowReview(kind, t, location.pathname === GALLERIES[kind] ? undefined : 1);
  navigate(GALLERIES[kind]);
}
/** Opens Review on what the gallery lists, its search and filters kept, as `title` names it. */
export function reviewListed(kind: Kind, title: string) {
  const c = choices(kind),
    start = fresh();
  const chosen = FILTERS.filter((k) => String(c[k]) !== String(start[k]));
  narrowReview(
    kind,
    {
      ...transient(kind),
      jump: undefined,
      within: { view: c.view, q: c.q.trim(), title },
    },
    undefined,
    Object.fromEntries(chosen.map((k) => [k, c[k]])),
  );
}
/** Shows the items that look most like `ids`, closest first, until the chip is removed. */
export function showSimilar(kind: Kind, ids: number[], title: string) {
  showAll(kind);
  setTransient(kind, { similar: { ids, title } });
}
/** Opens the gallery with only the filters or search in `patch`; Back puts it back as it was. */
export const showFiltered = (navigate: (to: string) => void, kind: Kind, patch: Partial<Choices>) =>
  openNarrowed(navigate, kind, () => {
    showAll(kind, patch);
    setTransient(kind, { filtered: true });
  });
/** Opens the gallery filtered to one model, LoRA or character, as Details' and Library's links do. */
export function showFacet(
  navigate: (to: string) => void,
  kind: Kind,
  facet: "model" | "lora" | "character",
  value: string,
) {
  showFiltered(navigate, kind, { [facet]: [value] });
}
/** Opens the plain list narrowed by `t`, as a run's or a chat's results, until its chip is removed. */
export function narrow(kind: Kind, t: Transient) {
  showAll(kind);
  setTransient(kind, t);
}
/** Opens what a gallery link asks for, given whether a `plugin` is on; true when it did. */
export function narrowFromLink(kind: Kind, search: string, plugin: (id: string) => boolean) {
  const to = linkTarget(search, (view) => hasView(view, kind, plugin));
  if (!to) return;
  if (to.view === "review" && hasNarrowing(to.narrowing))
    return narrowReview(kind, to.narrowing, 0);
  // The link's navigation has landed, and its entry is the narrowing's.
  if (Object.keys(to.narrowing).length) ride(kind, 0);
  if (to.view === "all") showAll(kind);
  else choose(kind, { view: to.view });
  setTransient(kind, to.narrowing);
}

// Time first, then Best First and Liked First together, then Shuffle alone and last; the time pair keeps its direction order.
export const SORTS: SortChoice<Sort>[][] = [
  [
    { value: "newest", label: "Newest First" },
    { value: "oldest", label: "Oldest First" },
  ],
  [
    { value: "best", label: "Best First", description: "What you're likely to like." },
    { value: "starred", label: "Liked First", description: "What you've already liked." },
  ],
  [{ value: "shuffle", label: "Shuffle" }],
];

/**
 * `SORTS` without those that don't apply here. One left without its pair joins the time sorts, as
 * only Shuffle stands alone.
 */
export function sortsWhere(applies: (sort: Sort) => boolean): SortChoice<Sort>[][] {
  const [time, ...rest] = SORTS.map((g) => g.filter((o) => applies(o.value)));
  const lone = (g: SortChoice<Sort>[]) => g.length === 1 && g[0]!.value !== "shuffle";
  return [[...time!, ...rest.filter(lone).flat()], ...rest.filter((g) => g.length && !lone(g))];
}

/** How alike Similar's items are, closest first. */
export const SIMILAR = { close: "Close", similar: "Similar", loose: "Loose" } as const;
/** Whether the gallery is in Review at its default filters with no search or narrowing. */
export const unfilteredReview = (kind: Kind) => {
  const c = choices(kind);
  return c.view === "review" && !filtersChanged(kind) && !c.q.trim() && !narrowedWithEntry(kind);
};
/** The grid's columns on this device; a feed has one. Discards shows in a dialog. */
export const columnsOf = (kind: Scope) => {
  const c = choices(kind);
  return c.layout === "feed" ? 1 : columnsOn(c.columns, kind === "discards");
};
/** Whether the grid heads each day, as it does sorted by date. */
export const byDay = (c: Choices) => c.sort === "newest" || c.sort === "oldest";
/** Sets the grid's columns on this device, within its range. */
export const setColumns = (kind: Scope, n: number) =>
  choose(kind, { columns: withColumns(choices(kind).columns, n) });

/** A list's search as it is typed: typing stays local, and the list follows a moment later. */
export function useTypedSearch(kind: () => Scope) {
  const saved = () => choices(kind()).q;
  const [text, setText] = createSignal(saved);
  let timer = 0;
  createEffect(saved, () => clearTimeout(timer));
  onCleanup(() => clearTimeout(timer));
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    const of = kind();
    timer = window.setTimeout(() => choose(of, { q: v }), 250);
  };
  return [text, type] as const;
}
