/** A saved Redlib feed: subreddits combined (`/r/a+b`) or a bookmarked user's posts. */
export interface RedlibFeed {
  id: string;
  name: string;
  path: string;
}

export const maxRedlibFeeds = 100;

export function isRedlibFeedPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length <= 7000 &&
    (/^\/r\/[a-z0-9_]{2,21}(?:\+[a-z0-9_]{2,21})*$/i.test(path) ||
      /^\/user\/[\w-]{1,20}\/submitted$/.test(path))
  );
}

/** The user a Redlib page belongs to (`/u/name`, `/user/name/…`), as Reddit spells the name. */
export const redlibUser = (path: string) =>
  path.match(/^\/u(?:ser)?\/([\w-]{1,20})(?=[/?#]|$)/)?.[1];

/** A bookmarked user's feed: the posts they submitted. */
export const redlibUserFeed = (user: string) => ({
  name: `u/${user}`,
  path: `/user/${user}/submitted`,
});

/** The single subreddit a Redlib page belongs to (`/r/name`, `/r/name/…`), lowercased. */
export const redlibSubreddit = (path: string) =>
  path.match(/^\/r\/([a-z0-9_]{2,21})(?=[/?#]|$)/i)?.[1].toLowerCase();

/** A bookmarked subreddit's feed. */
export const redlibSubredditFeed = (name: string) => ({ name: `r/${name}`, path: `/r/${name}` });

export type RedlibStatus = "available" | "banned" | "private" | "restricted" | "unknown";

export const subredditName = /^[a-z0-9_]{2,21}$/;

/**
 * The subreddits in typed names, r/ paths or Redlib links, lowercased, deduplicated and sorted;
 * throws on an invalid name.
 */
export function redlibSubreddits(input: string) {
  const names = input
    .trim()
    .toLowerCase()
    .replace(/https?:\/\/[^\s/]+\/(?:r\/)?/g, "")
    .split(/[\s,+]+/)
    .filter(Boolean)
    .map((value) => value.replace(/^\/?r\//, "").replace(/\/$/, ""));
  const invalid = names.find((name) => !subredditName.test(name));
  if (invalid)
    throw new Error(`Invalid subreddit: ${invalid}. Use 2–21 letters, numbers or underscores.`);
  return [...new Set(names)].sort();
}

export const redlibFeedSubreddits = (path: string) =>
  path.slice(3).toLowerCase().split("+").filter(Boolean);

export const redlibFeedPath = (names: string[]) => `/r/${names.join("+")}`;

export function redlibPagePath(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 8192 ||
    !value.startsWith("/") ||
    value.startsWith("//")
  )
    return;
  const origin = "https://redlib.invalid";
  if (!URL.canParse(value, origin)) return;
  const page = new URL(value, origin);
  if (page.origin === origin) return page.pathname + page.search + page.hash;
}

export function redlibPostId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{1,16}$/.test(value);
}

/** The kinds of Redlib page that list posts, each opening in its own remembered view. */
export type RedlibPlaceKind = "front" | "subreddit" | "user" | "search";

/** How a listing is sorted and, for sorts over time, the period it covers. */
export interface RedlibView {
  sort: string;
  period: string;
}

export const redlibPeriods = [
  { value: "hour", label: "Past Hour" },
  { value: "day", label: "Today" },
  { value: "week", label: "This Week" },
  { value: "month", label: "This Month" },
  { value: "year", label: "This Year" },
  { value: "all", label: "All Time" },
];

/** Each kind's sorts as Redlib names them, alphabetically. */
export const redlibSorts: Record<RedlibPlaceKind, string[]> = {
  front: ["controversial", "hot", "new", "rising", "top"],
  subreddit: ["controversial", "hot", "new", "rising", "top"],
  user: ["controversial", "hot", "new", "top"],
  search: ["comments", "hot", "new", "relevance", "top"],
};

/** The views places open in until an account chooses its own. */
export const redlibDefaultViews: Record<RedlibPlaceKind, RedlibView> = {
  front: { sort: "hot", period: "week" },
  subreddit: { sort: "hot", period: "week" },
  user: { sort: "new", period: "all" },
  search: { sort: "relevance", period: "all" },
};

/** Whether a sort covers a period, which Redlib asks for alongside it. */
export const redlibTimed = (kind: RedlibPlaceKind, sort: string) =>
  kind === "search" ? sort !== "new" : sort === "top" || sort === "controversial";

/** What Redlib shows when a path leaves out its sort or period. */
const unsorted: Record<RedlibPlaceKind, RedlibView> = {
  front: { sort: "hot", period: "day" },
  subreddit: { sort: "hot", period: "day" },
  user: { sort: "new", period: "day" },
  search: { sort: "relevance", period: "all" },
};

/**
 * A listing page: its kind, the place without its view (`base`), the view it shows and whether its
 * path chose that view's sort.
 */
export interface RedlibPlace {
  kind: RedlibPlaceKind;
  base: string;
  view: RedlibView;
  sorted: boolean;
}

/** The listing a Redlib path shows, or nothing for a post or another page. */
export function redlibPlace(path: string): RedlibPlace | undefined {
  if (!URL.canParse(path, "https://redlib.invalid")) return;
  const url = new URL(path, "https://redlib.invalid");
  const route = url.pathname.replace(/(?<=.)\/$/, "");
  const params = url.searchParams;
  const place = (kind: RedlibPlaceKind, base: string, sort: string | null | undefined) => {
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
export function redlibViewed(path: string, views: Record<RedlibPlaceKind, RedlibView>) {
  const place = redlibPlace(path);
  return place && !place.sorted ? redlibViewPath(place, views[place.kind]) : path;
}
