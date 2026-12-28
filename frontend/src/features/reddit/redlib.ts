import type { RedditFeed, RedditPostMedia } from "../../data/plugins/reddit/queries";

/** Whether a post's media is a GIF, which Redlib serves as a picture. */
export const isGif = (m: RedditPostMedia) => /\.gif(?:\?|$)/i.test(m.path);
/** A picture's path, whose file may say how it was made; a GIF's or a video's never does. */
export const stillPath = (m?: RedditPostMedia) =>
  m?.kind === "image" && !isGif(m) ? m.path : undefined;

/** A subreddit or user as one place. */
export type Member = { kind: "subreddit" | "user"; name: string };

/** Places Reddit makes itself; the front page is the empty path. */
export const HOME = { "": "Home", "/r/popular": "Popular", "/r/all": "All" } as const;
/** The account's liked posts, a place only Studio has. */
export const SAVED = "/saved";
const builtIn = (place: string): place is keyof typeof HOME => place in HOME;

export const memberPath = (m: Member) =>
  m.kind === "user" ? `/user/${m.name}/submitted` : `/r/${m.name}`;
export const memberLabel = (m: Member) => `${m.kind === "user" ? "u" : "r"}/${m.name}`;
export const feedPlace = (f: RedditFeed) =>
  f.user ? `/user/${f.user}/submitted` : `/r/${(f.subreddits ?? []).join("+")}`;

/** The one subreddit or user a place shows, lowercased, or nothing for Reddit's own places and feeds. */
export function memberOf(place: string): Member | undefined {
  if (builtIn(place)) return;
  const sub = /^\/r\/([\w-]{2,40})$/i.exec(place)?.[1];
  if (sub) return { kind: "subreddit", name: sub.toLowerCase() };
  const user = /^\/user\/([\w-]{1,20})\/submitted$/i.exec(place)?.[1];
  if (user) return { kind: "user", name: user.toLowerCase() };
}

export const placeLabel = (place: string, feeds: RedditFeed[] = []) => {
  if (place === SAVED) return "Liked";
  if (builtIn(place)) return HOME[place];
  const feed = feeds.find((f) => feedPlace(f) === place);
  if (feed) return feed.name;
  const m = memberOf(place);
  return m ? memberLabel(m) : place.slice(1);
};

export const SORTS = {
  controversial: "Controversial",
  hot: "Hot",
  new: "New",
  rising: "Rising",
  top: "Top",
} as const;
export const SEARCH_SORTS = {
  comments: "Comments",
  hot: "Hot",
  new: "New",
  relevance: "Relevance",
  top: "Top",
} as const;
export const PERIODS = {
  hour: "Past Hour",
  day: "Today",
  week: "This Week",
  month: "This Month",
  year: "This Year",
  all: "All Time",
} as const;
export type Sort = keyof typeof SORTS;
export type SearchSort = keyof typeof SEARCH_SORTS;
export type Period = keyof typeof PERIODS;
/** Whether a listing's sort ranks a stretch of time. */
export const timed = (sort: Sort) => sort === "top" || sort === "controversial";

/** The kinds of place, each of which keeps a sort of its own, as a search does. */
export type PlaceKind = "front" | "subreddit" | "user";
export const placeKind = (place: string): PlaceKind =>
  builtIn(place) ? "front" : memberOf(place)?.kind === "user" ? "user" : "subreddit";

/** What a listing shows: a place in a sort, or a search within it or, when `everywhere`, all of Reddit. */
export type Listing = {
  place: string;
  sort: Sort;
  period: Period;
  q: string;
  everywhere: boolean;
  searchSort: SearchSort;
  searchPeriod: Period;
};

/** Whether a place can hold a search of its own; Reddit's own places search all of Reddit. */
export const searchable = (place: string) => !builtIn(place) && place !== SAVED;

/** A listing's path on Redlib. */
export function listingPath(l: Listing) {
  const m = memberOf(l.place);
  if (l.q) {
    const within = !l.everywhere && searchable(l.place);
    const user = within && m?.kind === "user";
    const query = new URLSearchParams({
      q: user ? `author:${m.name} ${l.q}` : l.q,
      ...(within && !user && { restrict_sr: "on" }),
      sort: l.searchSort,
      t: l.searchPeriod,
    });
    return `${within && !user ? l.place : ""}/search?${query}`;
  }
  if (m?.kind === "user") {
    // Reddit has no rising posts of a user.
    const sort = l.sort === "rising" ? "hot" : l.sort;
    return `${l.place}?sort=${sort}${timed(sort) ? `&t=${l.period}` : ""}`;
  }
  return `${l.place}/${l.sort}${timed(l.sort) ? `?t=${l.period}` : ""}`;
}

const key = <T extends object>(of: T, value: string | null | undefined) =>
  value && value in of ? (value as keyof T) : undefined;

/**
 * A listing as Browse's address holds it, with the post open over it: "/r/pics/top?t=week",
 * "/r/pics/search?q=heron&sort=relevance&t=all" or "/hot/comments/abc123".
 */
export function listingAddress(l: Listing, post?: string) {
  const open = post ? `/comments/${post}` : "";
  if (l.place === SAVED)
    return `${SAVED}${open}${l.q ? `?${new URLSearchParams({ q: l.q })}` : ""}`;
  if (l.q) {
    const within = !l.everywhere && searchable(l.place);
    const query = new URLSearchParams({ q: l.q, sort: l.searchSort, t: l.searchPeriod });
    return `${within ? l.place : ""}/search${open}?${query}`;
  }
  return `${l.place}/${l.sort}${open}${timed(l.sort) ? `?t=${l.period}` : ""}`;
}

/** What an address names: a place or a search, the sort and time range it gives, and the post open over it. */
export type Address = {
  place: string;
  q: string;
  everywhere: boolean;
  sort?: Sort;
  searchSort?: SearchSort;
  period?: Period;
  post?: string;
};

/** Reads Browse's address, with or without its leading slash, as older links have it. */
export function readAddress(address: string): Address {
  const url = new URL(address.replace(/^\/?/, "/"), "https://studio.invalid");
  const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
  const post = parts.at(-2) === "comments" ? parts.splice(-2)[1]!.toLowerCase() : undefined;
  const search = parts.at(-1) === "search" && !!parts.pop();
  const period = key(PERIODS, url.searchParams.get("t"));
  const [first, name] = parts;
  const user = (first === "user" || first === "u") && name;
  const place = user
    ? `/user/${name}/submitted`
    : first === "r" && name
      ? `/r/${name}`
      : first === SAVED.slice(1)
        ? SAVED
        : "";
  const q = search || place === SAVED ? (url.searchParams.get("q") ?? "") : "";
  if (q && place !== SAVED)
    return {
      place,
      q,
      everywhere: !searchable(place),
      searchSort: key(SEARCH_SORTS, url.searchParams.get("sort")),
      period,
      post,
    };
  // The sort follows the place: a subreddit may itself be named for one.
  const sort = key(SORTS, parts[user ? 3 : place ? 2 : 0]);
  return { place, q, everywhere: false, sort, period, post };
}

/** What a pasted Reddit link names: a post, a share link Studio resolves to one, or a place to list. */
export type Link =
  | { post: { id: string; subreddit?: string } }
  | { share: { subreddit: string; code: string } }
  | { place: string; sort?: Sort; period?: Period }
  | { place: string; q: string; everywhere: boolean; searchSort?: SearchSort; period?: Period };

/** A Reddit path on the Redlib Studio links to, else on reddit.com. */
export const redditUrl = (redlib: string | undefined, path: string) =>
  `${redlib || "https://www.reddit.com"}${path}`;
export const postPath = (p: { id: string; subreddit?: string }) =>
  `${p.subreddit ? `/r/${p.subreddit}` : ""}/comments/${p.id}`;

/**
 * Reads a pasted reddit.com or redd.it link, or one on the Redlib Studio links to, or a typed
 * r/name, r/a+b or u/name; anything else is a search.
 */
export function redditLink(text: string, redlib?: string): Link | undefined {
  const raw = text.trim();
  if (/^\/?(?:r|u|user)\/[\w+-]+\/?$/i.test(raw))
    return redditLink(`https://www.reddit.com/${raw.replace(/^\//, "")}`);
  if (!URL.canParse(raw)) return;
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  const known = redlib && URL.canParse(redlib) && new URL(redlib).hostname === host;
  if (!known && !/^(?:[\w-]+\.)?(?:reddit\.com|redd\.it)$/.test(host)) return;
  const short = host === "redd.it" && /^\/(\w+)\/?$/.exec(url.pathname);
  const path = short ? `/comments/${short[1]}` : url.pathname;
  const post =
    /^\/(?:(?:r|u|user)\/([\w-]+)\/)?(?:comments|gallery)\/([a-z0-9]{1,16})(?:\/|$)/i.exec(path);
  if (post)
    return {
      post: {
        id: post[2]!.toLowerCase(),
        subreddit: /^\/u/i.test(path) ? `u_${post[1]}` : post[1],
      },
    };
  // A user's profile is the subreddit u_name.
  const share = /^\/(r|u|user)\/([\w-]+)\/s\/(\w+)\/?$/i.exec(path);
  if (share)
    return {
      share: {
        subreddit: /^r$/i.test(share[1]!) ? share[2]! : `u_${share[2]}`,
        code: share[3]!,
      },
    };
  const period = key(PERIODS, url.searchParams.get("t"));
  const q = url.searchParams.get("q")?.trim();
  const search = q && /^(?:\/r\/([\w+-]+))?\/search(?:\/|$)/i.exec(path);
  if (search) {
    const place = search[1] ? `/r/${search[1]}` : "";
    return {
      place,
      q,
      everywhere: !searchable(place),
      searchSort: key(SEARCH_SORTS, url.searchParams.get("sort")),
      period,
    };
  }
  const sub = /^\/r\/([\w+-]+)(?:\/(\w+))?/i.exec(path);
  if (sub) return { place: `/r/${sub[1]}`, sort: key(SORTS, sub[2]?.toLowerCase()), period };
  const user = /^\/u(?:ser)?\/([\w-]{1,20})/i.exec(path)?.[1];
  if (user)
    return {
      place: `/user/${user}/submitted`,
      sort: key(SORTS, url.searchParams.get("sort")),
      period,
    };
  return { place: "", sort: key(SORTS, path.slice(1)), period };
}

const subreddit = /^[a-z0-9_]{2,21}$/;
const entry = (s: string) =>
  s
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/^\/?r\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();

/** Subreddit names from names, r/ links or a feed's r/a+b, lowercased, each once, and the first entry that names none. */
export function typed(text: string) {
  const entries = text.split(/[\s,+]+/).filter(Boolean);
  return {
    names: [...new Set(entries.map(entry).filter((s) => subreddit.test(s)))],
    invalid: entries.find((s) => !subreddit.test(entry(s))),
  };
}
export const names = (text: string) => typed(text).names;

/** Feeds as lines to share, `Name: a+b+c`. */
export const exportFeeds = (feeds: RedditFeed[]) =>
  feeds
    .map((f) => `${f.name}: ${f.user ? `u/${f.user}` : (f.subreddits ?? []).join("+")}`)
    .join("\n");

/** An ID for a feed's name that no other feed has. */
export function feedId(name: string, taken: string[]) {
  const id =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 56) || "feed";
  let unique = id;
  for (let n = 2; taken.includes(unique); n++) unique = `${id}-${n}`;
  return unique;
}

/**
 * Feeds read from lines such as `Name: a+b+c`, a Redlib or Reddit link to several subreddits, or a
 * bare `a+b+c`, which is named for its first subreddits. A line naming a feed there already adds to it, and one of a user followed
 * already changes nothing.
 */
export function importFeeds(text: string, feeds: RedditFeed[]) {
  const next = feeds.map((f) => ({ ...f }));
  let read = 0;
  for (const line of text.split("\n")) {
    // The last colon ends the name, which may hold others; a link's own never does.
    const named = /^\s*((?:(?!:\/\/).){1,80}\S|\S)\s*:\s*(?!\/\/)(.+)$/.exec(line);
    const user = /^u\/([\w-]{1,20})$/.exec(named?.[2]?.trim() ?? "")?.[1];
    const subreddits = user ? [] : names(named?.[2] ?? line);
    if (!user && !subreddits.length) continue;
    const name = named?.[1] ?? subreddits.slice(0, 2).join(" & ");
    read++;
    if (user && next.some((f) => f.user?.toLowerCase() === user.toLowerCase())) continue;
    const there = next.filter((f) => f.name.toLowerCase() === name.toLowerCase() && !f.user);
    const lacks = (f: RedditFeed) =>
      subreddits.filter((s) => !f.subreddits?.some((had) => had.toLowerCase() === s));
    if (!user && there.length) {
      if (there.every((f) => lacks(f).length))
        there[0]!.subreddits = [...(there[0]!.subreddits ?? []), ...lacks(there[0]!)];
    } else
      next.push({
        id: feedId(
          name,
          next.map((f) => f.id),
        ),
        name,
        subreddits,
        ...(user && { user }),
      });
  }
  return { feeds: next, read };
}
