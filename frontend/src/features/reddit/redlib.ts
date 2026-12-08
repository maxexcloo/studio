// Redlib's pages by their paths: what a page lists, the view it shows, and the paths of feeds and
// views. The browser's link (`?reddit=`) holds the Redlib path it opens.
import type { RedditFeed } from "studio-web/reddit";

/** The kinds of Redlib page that list posts, each opening in its own remembered view. */
export type RedlibKind = "front" | "search" | "subreddit" | "user";
export type RedlibView = { sort: string; period: string };

/** A listing: its kind, the place without its view (`base`) and whether its path chose a sort. */
export type RedlibPlace = { kind: RedlibKind; base: string; view: RedlibView; sorted: boolean };

export const redlibPeriods = [
  { value: "hour", label: "Past Hour" },
  { value: "day", label: "Today" },
  { value: "week", label: "This Week" },
  { value: "month", label: "This Month" },
  { value: "year", label: "This Year" },
  { value: "all", label: "All Time" },
];

/** Each kind's sorts as Redlib names them, alphabetically; a user's posts have no Rising. */
export const redlibSorts: Record<RedlibKind, string[]> = {
  front: ["controversial", "hot", "new", "rising", "top"],
  search: ["comments", "hot", "new", "relevance", "top"],
  subreddit: ["controversial", "hot", "new", "rising", "top"],
  user: ["controversial", "hot", "new", "top"],
};

/** The views places open in until the account chooses its own. */
export const redlibDefaultViews: Record<RedlibKind, RedlibView> = {
  front: { sort: "hot", period: "week" },
  search: { sort: "relevance", period: "all" },
  subreddit: { sort: "hot", period: "week" },
  user: { sort: "new", period: "all" },
};

/** Whether a sort covers a period, which Redlib asks for alongside it. */
export const redlibTimed = (kind: RedlibKind, sort: string) =>
  kind === "search" ? sort !== "new" : sort === "top" || sort === "controversial";

/** What Redlib shows when a path leaves out its sort or period. */
const unsorted: Record<RedlibKind, RedlibView> = {
  front: { sort: "hot", period: "day" },
  search: { sort: "relevance", period: "all" },
  subreddit: { sort: "hot", period: "day" },
  user: { sort: "new", period: "day" },
};

const local = "https://redlib.invalid";

/** A path on the Redlib site, or nothing for anything else. */
export function redlibPath(value: unknown) {
  if (typeof value !== "string" || value.length > 8192 || !/^\/(?!\/)/.test(value)) return;
  if (!URL.canParse(value, local)) return;
  const page = new URL(value, local);
  if (page.origin === local) return page.pathname + page.search + page.hash;
}

/** The listing a Redlib path shows, or nothing for a post or another page. */
export function redlibPlace(path: string): RedlibPlace | undefined {
  if (!URL.canParse(path, local)) return;
  const url = new URL(path, local);
  const route = url.pathname.replace(/(?<=.)\/$/, "");
  const params = url.searchParams;
  const place = (kind: RedlibKind, base: string, sort: string | null | undefined) => {
    const period = params.get("t");
    return {
      kind,
      base,
      view: {
        sort: sort && redlibSorts[kind].includes(sort) ? sort : unsorted[kind].sort,
        period:
          period && redlibPeriods.some(({ value }) => value === period)
            ? period
            : unsorted[kind].period,
      },
      sorted: Boolean(sort),
    };
  };
  let match = /^\/(\w+)?$/.exec(route);
  if (match && (!match[1] || redlibSorts.front.includes(match[1])))
    return place("front", "/", match[1]);
  match = /^\/r\/([\w+]+)(?:\/(\w+))?$/.exec(route);
  if (match && (!match[2] || redlibSorts.subreddit.includes(match[2])))
    return place("subreddit", `/r/${match[1]}`, match[2] ?? params.get("sort"));
  match = /^\/u(?:ser)?\/([\w-]{1,20})(\/(?:overview|submitted|comments))?$/.exec(route);
  if (match) return place("user", `/user/${match[1]}${match[2] ?? ""}`, params.get("sort"));
  match = /^(\/r\/[\w+]+)?\/search$/.exec(route);
  const q = params.get("q");
  if (match && q) {
    const search = new URLSearchParams({ q });
    for (const name of ["restrict_sr", "type"]) {
      const value = params.get(name);
      if (value) search.set(name, value);
    }
    return place("search", `${match[1] ?? ""}/search?${search}`, params.get("sort"));
  }
}

/** A place's path in a view. */
export function redlibViewPath(
  { kind, base }: Pick<RedlibPlace, "kind" | "base">,
  view: RedlibView,
) {
  const period = redlibTimed(kind, view.sort) ? `t=${view.period}` : "";
  if (kind === "front" || kind === "subreddit")
    return `${kind === "front" ? "" : base}/${view.sort}${period && `?${period}`}`;
  return `${base}${base.includes("?") ? "&" : "?"}sort=${view.sort}${period && `&${period}`}`;
}

/** A path opened in the account's view for its kind, unless it chose its own sort. */
export function redlibViewed(path: string, views: Record<RedlibKind, RedlibView>) {
  const place = redlibPlace(path);
  return place && !place.sorted ? redlibViewPath(place, views[place.kind]) : path;
}

/** The user a Redlib page belongs to (`/u/name`, `/user/name/…`), as Reddit spells the name. */
export const redlibUser = (path: string) =>
  path.match(/^\/u(?:ser)?\/([\w-]{1,20})(?=[/?#]|$)/)?.[1];

/** The single subreddit a Redlib page belongs to (`/r/name`, `/r/name/…`), lowercased. */
export const redlibSubreddit = (path: string) =>
  path.match(/^\/r\/([a-z0-9_]{2,21})(?=[/?#]|$)/i)?.[1]!.toLowerCase();

/** A saved feed's Redlib page: its subreddits together, or its user's posts. */
export const feedPath = (feed: RedditFeed) =>
  feed.user ? `/user/${feed.user}/submitted` : `/r/${(feed.subreddits ?? []).join("+")}`;

/** The Redlib path of a pasted Reddit link: a post, a share link or any other page. */
export function redditLinkPath(link: string) {
  if (!URL.canParse(link)) return;
  const url = new URL(link);
  if (!/^(?:[\w-]+\.)?(?:reddit\.com|redd\.it)$/i.test(url.hostname)) return;
  const short = url.hostname.toLowerCase() === "redd.it" && /^\/(\w+)\/?$/.exec(url.pathname);
  return redlibPath(short ? `/comments/${short[1]}` : url.pathname + url.search);
}

/** Subreddit names as Studio keeps them: lower case, without r/ or links, once each. */
export const subredditsOf = (text: string) => [
  ...new Set(
    text
      .split(/[\s,+]+/)
      .map((entry) =>
        entry
          .trim()
          .replace(/^https?:\/\/[^/]+/i, "")
          .replace(/^\/?r\//i, "")
          .replace(/\/.*$/, "")
          .toLowerCase(),
      )
      .filter(Boolean),
  ),
];
export const isSubreddit = (value: string) => /^[a-z0-9_]{2,21}$/.test(value);

/** The post a Redlib path shows (`/r/pics/comments/abc/title`, `/comments/abc`). */
export function redlibPost(path: string) {
  if (!URL.canParse(path, local)) return;
  const match = /^\/(?:r\/(\w+)\/)?comments\/([a-z0-9]{1,16})(?:\/|$)/i.exec(
    new URL(path, local).pathname,
  );
  return match ? { subreddit: match[1], id: match[2]!.toLowerCase() } : undefined;
}
