import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client.ts";
import type {
  RedditAsset,
  RedditAvailability,
  RedditBookmark,
  RedditFeed,
  RedditPost,
  RedditSubredditState,
} from "../../api/types.gen.ts";

export type {
  RedditAsset,
  RedditAvailability,
  RedditBookmark,
  RedditFeed,
  RedditPost,
  RedditSubredditState,
};

/** What a listing shows: a saved feed, one subreddit or user, or a search (within a subreddit). */
export type RedditSource =
  | { kind: "feed"; id: string }
  | { kind: "search"; q: string; subreddit?: string }
  | { kind: "subreddit"; name: string }
  | { kind: "user"; name: string };
export type RedditListing = { source: RedditSource; sort: string; period: string };

/** Top and Controversial cover a period, as does every search sort but New. */
export const redditTimed = (sort: string, search = false) =>
  search ? sort !== "new" : sort === "top" || sort === "controversial";

/** Every Reddit query sits under one root, which the plugin's events refresh. */
export const redditKeys = {
  all: ["plugin", "reddit"],
  bookmarks: ["plugin", "reddit", "bookmarks"],
  feeds: ["plugin", "reddit", "feeds"],
  posts: (listing: RedditListing) => ["plugin", "reddit", "posts", listing],
  post: (id: string) => ["plugin", "reddit", "post", id],
  redlib: ["plugin", "reddit", "redlib"],
  status: (name: string) => ["plugin", "reddit", "status", name],
} as const;

function posts({ source, sort, period }: RedditListing, after: string, signal: AbortSignal) {
  const timed = redditTimed(sort, source.kind === "search");
  const query = { after: after || undefined, sort, period: timed ? period : undefined };
  switch (source.kind) {
    case "feed":
      return api.request("GET /api/plugins/reddit/feeds/{id}/posts", {
        params: { id: source.id },
        query,
        signal,
      });
    case "search":
      return api.request("GET /api/plugins/reddit/search", {
        query: { ...query, q: source.q, subreddit: source.subreddit },
        signal,
      });
    case "subreddit":
      return api.request("GET /api/plugins/reddit/subreddits/{name}", {
        params: { name: source.name },
        query,
        signal,
      });
    case "user":
      return api.request("GET /api/plugins/reddit/users/{name}", {
        params: { name: source.name },
        query,
        signal,
      });
  }
}

const fresh = 60_000;

export const redditQueries = {
  /** The account's saved posts, subreddits and users. */
  bookmarks: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/reddit/bookmarks", { signal }),
      queryKey: redditKeys.bookmarks,
    }),
  feeds: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/reddit/feeds", { signal }),
      queryKey: redditKeys.feeds,
    }),
  post: (id: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/reddit/posts/{id}", { params: { id }, signal }),
      queryKey: redditKeys.post(id),
      staleTime: fresh,
    }),
  posts: (listing: RedditListing) =>
    infiniteQueryOptions({
      getNextPageParam: (page: { after: string }) => page.after || undefined,
      initialPageParam: "",
      queryFn: ({ pageParam, signal }) => posts(listing, pageParam, signal),
      queryKey: redditKeys.posts(listing),
      staleTime: fresh,
    }),
  /** The Redlib site the plugin names, if any, to open posts there. */
  redlib: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/reddit/redlib", { signal }),
      queryKey: redditKeys.redlib,
      staleTime: Infinity,
    }),
  /** Whether a subreddit can be read: banned, private, quarantined and so on. */
  status: (name: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/reddit/subreddits/{name}/status", {
          params: { name },
          signal,
        }),
      queryKey: redditKeys.status(name),
      retry: false,
      staleTime: 10 * 60_000,
    }),
};
