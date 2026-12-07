import { queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client.ts";
import type { RedditBookmark, RedditFeed } from "../../api/types.gen.ts";

export type { RedditBookmark, RedditFeed };

/** Every Reddit query sits under one root, which the plugin's events refresh. */
export const redditKeys = {
  all: ["plugin", "reddit"],
  bookmarks: ["plugin", "reddit", "bookmarks"],
  feeds: ["plugin", "reddit", "feeds"],
  redlib: ["plugin", "reddit", "redlib"],
} as const;

export const redditQueries = {
  /** The account's saved subreddits and users. */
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
  /** The Redlib site the browser frames. */
  redlib: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/reddit/redlib", { signal }),
      queryKey: redditKeys.redlib,
      staleTime: Infinity,
    }),
};
