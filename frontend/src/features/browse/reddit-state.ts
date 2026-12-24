import { createSignal } from "solid-js";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import type { Columns } from "../../lib/columns";
import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";
import { tileShown, type TileShow } from "../../ui/tile-show";
import type { SavedSort } from "./reddit-bar";
import {
  listingAddress,
  listingPath,
  type Listing,
  type Period,
  placeKind,
  readAddress,
  redditLink,
  SAVED,
  type SearchSort,
  type Sort,
} from "./redlib";

export type Layout = "grid" | "masonry" | "feed";
export type Veil = "show" | "blur" | "hide";

/** How the account likes Reddit shown, and where it opens. */
export const [prefs, savePrefs] = persisted("reddit", {
  display: "feed" as Layout,
  columns: [2, 5] as Columns,
  /** What tiles show, as the View menu's Show chooses. */
  show: {} as Partial<TileShow>,
  mediaOnly: true,
  hideImported: false,
  nsfw: "show" as Veil,
  spoilers: "blur" as Veil,
  home: "",
  /** The sort each kind of place, and a search, was last given. */
  sorts: {
    front: { sort: "hot" as Sort, period: "week" as Period },
    search: { sort: "relevance" as SearchSort, period: "all" as Period },
    subreddit: { sort: "hot" as Sort, period: "week" as Period },
    user: { sort: "new" as Sort, period: "all" as Period },
  },
  savedSort: "saved" as SavedSort,
  /** Places opened lately, newest first. */
  recent: [] as string[],
});

/** What tiles show: everything, until chosen. */
export const shown = () => tileShown(prefs.show);

/** A phone's grid of pictures runs edge to edge as a photo grid: no gaps, corners or rings. */
export const flush = () => !desktop() && prefs.display === "grid";

/** Where Reddit is, kept while the app is open so leaving for Studio and coming back changes nothing. */
type Spot = { place: string; q: string; everywhere: boolean };
export const [spot, setSpot] = createSignal<Spot>({ place: prefs.home, q: "", everywhere: false });
/** The places opened on the way here, which Back returns through. */
export const [trail, setTrail] = createSignal<Spot[]>([]);
/** This visit's searches, newest first; never stored. */
export const [searches, setSearches] = createSignal<string[]>([]);

const listingOf = (s: Spot): Listing => ({
  ...s,
  ...prefs.sorts[placeKind(s.place)],
  searchSort: prefs.sorts.search.sort,
  searchPeriod: prefs.sorts.search.period,
});
export const listing = () => listingOf(spot());
export const path = () => (spot().place === SAVED ? SAVED : listingPath(listing()));

/** The listing as Browse's address holds it, with the post open over it. */
export const address = (post?: string) => listingAddress(listing(), post);

/** How far each listing was scrolled. */
export const scrolled = new Map<string, number>();

const same = (a: Spot, b: Spot) =>
  a.place.toLowerCase() === b.place.toLowerCase() && a.q === b.q && a.everywhere === b.everywhere;

/** Whether the listing shown was come back to, which shows as it was left rather than fading in. */
let returned = false;
export const cameBack = () => returned;

export function go(to: Partial<Spot>) {
  const from = spot();
  const next = { place: from.place, q: "", everywhere: false, ...to };
  if (same(from, next)) return;
  // A listing opened afresh starts at its top; Back keeps its place.
  scrolled.delete(next.place === SAVED ? SAVED : listingPath(listingOf(next)));
  setTrail((t) => [...t.slice(-19), from]);
  returned = false;
  setSpot(next);
  if (next.q) setSearches((s) => [next.q, ...s.filter((q) => q !== next.q)].slice(0, 6));
}
/** Keeps a subreddit or user among those opened lately, once it has answered. */
export function remember(place: string) {
  if (!/^\/(?:r|user)\//.test(place) || prefs.recent[0] === place) return;
  const others = prefs.recent.filter((p) => p.toLowerCase() !== place.toLowerCase());
  savePrefs({ recent: [place, ...others].slice(0, 8) });
}
export const open = (place: string) => go({ place });
export function back() {
  const to = trail().at(-1);
  if (!to) return;
  returned = true;
  setTrail((t) => t.slice(0, -1));
  setSpot(to);
}

/**
 * Opens what Browse's address names, with nothing behind it but Studio, and returns the post it had
 * open. A sort it gives becomes that kind of place's; one it leaves out stays.
 */
export function openAddress(text: string) {
  const at = readAddress(text);
  go({ place: at.place, q: at.q, everywhere: at.everywhere });
  setTrail([]);
  const kind = placeKind(at.place);
  const { search } = prefs.sorts;
  const was = prefs.sorts[kind];
  if (at.q && at.place !== SAVED)
    savePrefs({
      sorts: {
        ...prefs.sorts,
        search: { sort: at.searchSort ?? search.sort, period: at.period ?? search.period },
      },
    });
  else if (at.sort)
    savePrefs({
      sorts: { ...prefs.sorts, [kind]: { sort: at.sort, period: at.period ?? was.period } },
    });
  return at.post;
}

/** Opens what typed text names: a place, else a search within `everywhere` or this place; returns a post's link for the caller. */
export function openText(text: string, redlib?: string, everywhere = false) {
  const link = redditLink(text, redlib);
  if (!link) {
    const q = text.trim();
    // All of Reddit is searched from the front page, not from the saved posts.
    if (q) go({ q, everywhere, ...(everywhere && spot().place === SAVED && { place: "" }) });
    return;
  }
  if (!("place" in link)) return link;
  go({ place: link.place, q: link.q ?? "" });
  if (link.sort || link.period) {
    const kind = placeKind(link.place);
    const was = prefs.sorts[kind];
    savePrefs({
      sorts: {
        ...prefs.sorts,
        [kind]: { sort: link.sort ?? was.sort, period: link.period ?? was.period },
      },
    });
  }
}

/** The post read in its sheet, at its comments when asked for them. */
export const [reading, setReading] = createSignal<{ post: RedditPost; comments?: boolean }>();

/** Gallery items made from posts during this visit, by post and place in it, ahead of the next listing. */
const [fresh, setFresh] = createSignal<ReadonlyMap<string, number>>(new Map());
export const imported = (p: RedditPost, index: number) =>
  fresh().get(`${p.id}:${index}`) ?? p.media?.[index]?.mediaId;
export const noteImported = (p: RedditPost, index: number, id: number) =>
  setFresh((m) => new Map(m).set(`${p.id}:${index}`, id));
/** Whether all a post holds is in the gallery. */
export const allImported = (p: RedditPost) =>
  !!p.media?.length && p.media.every((_, i) => imported(p, i));

/** Whether the view's choices show a post. An import made just now stays until the next listing. */
export const visible = (p: RedditPost) =>
  !(prefs.mediaOnly && !p.media?.length) &&
  !(prefs.nsfw === "hide" && p.nsfw) &&
  !(prefs.spoilers === "hide" && p.spoiler) &&
  !(prefs.hideImported && !!p.media?.length && p.media.every((m) => m.mediaId));
/** Why a post's picture is blurred, if it is. */
export const veil = (p: RedditPost) =>
  p.nsfw && prefs.nsfw === "blur"
    ? "NSFW"
    : p.spoiler && prefs.spoilers === "blur"
      ? "Spoiler"
      : undefined;
/** The view's choices away from their defaults that hide posts. */
export const hiding = () => +(prefs.nsfw === "hide") + +(prefs.spoilers === "hide");
