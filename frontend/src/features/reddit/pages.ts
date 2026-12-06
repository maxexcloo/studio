// Reddit's pages as the browser's link (`?reddit=`) names them: `/` for the front page, `/r/<name>`,
// `/u/<name>`, `/f/<feed>`, `/search?q=…` (within `r=<name>`) and `/comments/<id>` for one post,
// with `sort` and `t` (period) where a page leaves its kind's remembered view.
import type { RedditListing, RedditSource } from "studio-web/reddit";

export type RedditPlace =
  | { kind: "feed"; id: string }
  | { kind: "front" }
  | { kind: "post"; id: string }
  | { kind: "search"; q: string; subreddit?: string }
  | { kind: "subreddit"; name: string }
  | { kind: "user"; name: string };
export type RedditView = { sort: string; period: string };
export type RedditPage = { place: RedditPlace } & Partial<RedditView>;
export type RedditViewKind = "feed" | "search" | "subreddit" | "user";

const name = /^[A-Za-z0-9_-]{1,40}$/;
const feedId = /^[a-z0-9_-]{1,64}$/;
const postId = /^[a-z0-9]{1,16}$/;

/** Reddit's front page as the API reads it. */
const front = "popular";

/** Sorts for each kind of listing, alphabetical; a user's posts have no Rising. */
export const redditSorts: Record<RedditViewKind, string[]> = {
  feed: ["controversial", "hot", "new", "rising", "top"],
  search: ["comments", "hot", "new", "relevance", "top"],
  subreddit: ["controversial", "hot", "new", "rising", "top"],
  user: ["controversial", "hot", "new", "top"],
};
export const redditPeriods = [
  { value: "hour", label: "Past Hour" },
  { value: "day", label: "Today" },
  { value: "week", label: "This Week" },
  { value: "month", label: "This Month" },
  { value: "year", label: "This Year" },
  { value: "all", label: "All Time" },
];
/** The view each kind opens in until the account chooses its own. */
export const redditDefaultViews: Record<RedditViewKind, RedditView> = {
  feed: { sort: "hot", period: "week" },
  search: { sort: "relevance", period: "all" },
  subreddit: { sort: "hot", period: "week" },
  user: { sort: "new", period: "all" },
};

/** The listing kind a place is, whose view it opens in; a post has none. */
export function viewKind(place: RedditPlace): RedditViewKind | undefined {
  if (place.kind === "post") return;
  return place.kind === "front" ? "subreddit" : place.kind;
}

export function redditPage(value: string | null): RedditPage | undefined {
  if (!value || value.length > 2000 || !/^\/(?!\/)/.test(value)) return;
  const url = new URL(value, "https://reddit.invalid");
  const [kind, id, ...rest] = url.pathname.split("/").filter(Boolean);
  const params = url.searchParams;
  const view = {
    ...(params.has("sort") && { sort: params.get("sort")! }),
    ...(params.has("t") && { period: params.get("t")! }),
  };
  const place: RedditPlace | undefined =
    rest.length > 0
      ? undefined
      : !kind
        ? { kind: "front" }
        : kind === "r" && id && name.test(id)
          ? { kind: "subreddit", name: id }
          : kind === "u" && id && name.test(id)
            ? { kind: "user", name: id }
            : kind === "f" && id && feedId.test(id)
              ? { kind: "feed", id }
              : kind === "comments" && id && postId.test(id)
                ? { kind: "post", id }
                : kind === "search" && !id && params.get("q")?.trim()
                  ? {
                      kind: "search",
                      q: params.get("q")!.trim().slice(0, 256),
                      ...(params.get("r") && name.test(params.get("r")!)
                        ? { subreddit: params.get("r")! }
                        : {}),
                    }
                  : undefined;
  if (!place) return;
  const kindOf = viewKind(place);
  if (view.sort && (!kindOf || !redditSorts[kindOf].includes(view.sort))) return;
  if (view.period && !redditPeriods.some(({ value }) => value === view.period)) return;
  return { place, ...view };
}

export function redditPath({ place, sort, period }: RedditPage) {
  const params = new URLSearchParams();
  const path =
    place.kind === "front"
      ? "/"
      : place.kind === "subreddit"
        ? `/r/${place.name}`
        : place.kind === "user"
          ? `/u/${place.name}`
          : place.kind === "feed"
            ? `/f/${place.id}`
            : place.kind === "post"
              ? `/comments/${place.id}`
              : "/search";
  if (place.kind === "search") {
    params.set("q", place.q);
    if (place.subreddit) params.set("r", place.subreddit);
  }
  if (sort) params.set("sort", sort);
  if (period) params.set("t", period);
  return params.size ? `${path}?${params}` : path;
}

/** What studio-web lists for a page, in the view chosen. */
export function redditListing(place: RedditPlace, view: RedditView): RedditListing | undefined {
  const source: RedditSource | undefined =
    place.kind === "front"
      ? { kind: "subreddit", name: front }
      : place.kind === "post"
        ? undefined
        : place;
  return source && { source, ...view };
}

/** The page's name in the header. */
export function placeName(place: RedditPlace, feedName?: string) {
  switch (place.kind) {
    case "feed":
      return feedName ?? "Feed";
    case "front":
      return "Front Page";
    case "post":
      return "Post";
    case "search":
      return place.subreddit ? `Search r/${place.subreddit}` : "Search";
    case "subreddit":
      return `r/${place.name}`;
    case "user":
      return `u/${place.name}`;
  }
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
