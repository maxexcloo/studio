import { FileText, Film, Image, Images, Rss } from "lucide";
import { createSignal } from "solid-js";

import { places } from "../../app/browse/browsing";
import { persisted } from "../../lib/saved/persisted";
import type { Columns } from "../../lib/screen/columns";
import { desktop } from "../../lib/screen/viewport";
import { deleted } from "../../queries/media/media";
import { tileShown, type Layout, type TileShow } from "../../ui/media/tile-view";
import type { RedditPost } from "./queries";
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

/** The kinds of post listed: All, Media (any picture or clip), Posts (words or a link), Images and Videos. */
export type PostKind = "all" | "media" | "posts" | "images" | "videos";
export const SHOWS: { value: PostKind; label: string; icon: typeof Film }[] = [
  { value: "all", label: "All", icon: Rss },
  { value: "media", label: "Media", icon: Images },
  { value: "posts", label: "Posts", icon: FileText },
  { value: "images", label: "Images", icon: Image },
  { value: "videos", label: "Videos", icon: Film },
];
export type Veil = "show" | "blur" | "hide";

/** How the account likes Reddit shown, and where it opens. */
export const [prefs, savePrefs] = persisted("reddit", {
  display: "masonry" as Layout,
  columns: [2, 5] as Columns,
  /** What tiles show, as the View menu's Show chooses. */
  show: {} as Partial<TileShow>,
  /** The kind of post last listed, where Reddit opens. */
  tab: "media" as PostKind,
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
/** `list` is the collection of liked posts shown. */
type Spot = { place: string; q: string; everywhere: boolean; show: PostKind; list: string };
export const [spot, setSpot] = createSignal<Spot>({
  place: prefs.home,
  q: "",
  everywhere: false,
  show: prefs.tab,
  list: "",
});
/** The places opened on the way here, each with the post open over it, which Back returns through. */
export const [trail, setTrail] = createSignal<{ spot: Spot; post?: string }[]>([], {
  ownedWrite: true,
});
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
/** Keys each listing's scroll position by both path and active PostKind tab. */
export const scrollKey = () => `${path()} ${spot().show}`;

/** An address with the tab it shows, which Media leaves out, and the collection of liked posts. */
const showing = (at: string, show: PostKind) => {
  const p = new URLSearchParams();
  if (show !== "media") p.set("show", show);
  if (spot().place === SAVED && spot().list) p.set("list", spot().list);
  return p.size ? `${at}${at.includes("?") ? "&" : "?"}${p}` : at;
};
/** The listing as Browse's address holds it, with the post open over it. */
export const address = (post?: string) => showing(listingAddress(listing(), post), spot().show);
/** The address of the listing on screen as another tab shows it. */

/** How far each listing was scrolled. */
export const scrolled = new Map<string, number>();

const same = (a: Spot, b: Spot) =>
  a.place.toLowerCase() === b.place.toLowerCase() &&
  a.q === b.q &&
  a.everywhere === b.everywhere &&
  a.show === b.show &&
  a.list === b.list;

/** Whether the listing shown was come back to, which shows as it was left rather than fading in. */
let returned = false;
export const cameBack = () => returned;

export function go(to: Partial<Spot>, options?: { replace?: boolean }) {
  const from = spot();
  const next = { place: from.place, q: "", everywhere: false, show: from.show, list: "", ...to };
  if (same(from, next)) return;
  // A listing opened afresh starts at its top; Back keeps its place.
  scrolled.delete(`${next.place === SAVED ? SAVED : listingPath(listingOf(next))} ${next.show}`);
  if (!options?.replace) {
    const { post } = readAddress(places().reddit ?? "");
    setTrail((t) => [...t.slice(-19), { spot: from, post }]);
  }
  returned = false;
  setSpot(next);
  if (next.show !== prefs.tab) savePrefs({ tab: next.show });
  if (next.q) setSearches((s) => [next.q, ...s.filter((q) => q !== next.q)].slice(0, 6));
}
/** Keeps a subreddit or user among those opened lately, once it has answered. */
export function remember(place: string) {
  if (!/^\/(?:r|user)\//.test(place) || prefs.recent[0] === place) return;
  const others = prefs.recent.filter((p) => p.toLowerCase() !== place.toLowerCase());
  savePrefs({ recent: [place, ...others].slice(0, 8) });
}
export const open = (place: string) => go({ place });
/** Returns to the last place, and returns the post that was open over it. */
export function back() {
  const to = trail().at(-1);
  if (!to) return undefined;
  returned = true;
  setTrail((t) => t.slice(0, -1));
  setSpot(to.spot);
  return to.post;
}

/**
 * Opens what Browse's address names, with nothing behind it but Studio, and returns the post it had
 * open. A sort it gives becomes that kind of place's; one it leaves out stays.
 */
export function openAddress(text: string) {
  const at = readAddress(text);
  const asked = new URLSearchParams(text.split("?")[1]);
  const show = SHOWS.find((s) => s.value === asked.get("show"))?.value ?? "media";
  const list = at.place === SAVED ? (asked.get("list") ?? "") : "";
  go({ place: at.place, q: at.q, everywhere: at.everywhere, show, list });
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
    // All of Reddit is searched from the front page, not from the liked posts.
    if (q) go({ q, everywhere, ...(everywhere && spot().place === SAVED && { place: "" }) });
    return;
  }
  if (!("place" in link)) return link;
  if ("q" in link) {
    // Its order first, so the search is read once, in it.
    const { search } = prefs.sorts;
    savePrefs({
      sorts: {
        ...prefs.sorts,
        search: { sort: link.searchSort ?? search.sort, period: link.period ?? search.period },
      },
    });
    return go({ place: link.place, q: link.q, everywhere: link.everywhere });
  }
  go({ place: link.place });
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
export const [reading, setReading] = createSignal<
  { post: RedditPost; comments?: boolean } | undefined
>(undefined, { ownedWrite: true });

/** Gallery items made from posts during this visit, by post and place in it, ahead of the next listing. */
const [fresh, setFresh] = createSignal<ReadonlyMap<string, number>>(new Map());
export const imported = (p: RedditPost, index: number) => {
  const id = fresh().get(`${p.id}:${index}`) ?? p.media?.[index]?.mediaId;
  return id && !deleted().has(id) ? id : undefined;
};
export const noteImported = (p: RedditPost, index: number, id: number) =>
  setFresh((m) => new Map(m).set(`${p.id}:${index}`, id));
/** Whether all a post holds is in the gallery. */
export const allImported = (p: RedditPost) =>
  !!p.media?.length && p.media.every((_, i) => imported(p, i));

/** Whether a tab lists a post: All does, Media with any picture or clip, Images and Videos by its first picture or clip, Posts those without. */
export const shows = (p: RedditPost, show: PostKind) => {
  const first = p.media?.[0];
  if (show === "all") return true;
  if (show === "posts") return !first;
  if (show === "videos") return first?.kind === "video";
  return !!first && (show === "media" || first.kind !== "video");
};
/** Whether the view's choices show a post. An import made just now stays until the next listing. */
export const visible = (p: RedditPost) =>
  shows(p, spot().show) &&
  !(prefs.nsfw === "hide" && p.nsfw) &&
  !(prefs.spoilers === "hide" && p.spoiler) &&
  !(
    prefs.hideImported &&
    !!p.media?.length &&
    p.media.every((m) => m.mediaId && !deleted().has(m.mediaId))
  );
/** Why a post's picture is blurred, if it is. */
export const veil = (p: RedditPost) =>
  p.nsfw && prefs.nsfw === "blur"
    ? "NSFW"
    : p.spoiler && prefs.spoilers === "blur"
      ? "Spoiler"
      : undefined;
/** The view's choices away from their defaults that hide posts. */
export const hiding = () => +(prefs.nsfw === "hide") + +(prefs.spoilers === "hide");
