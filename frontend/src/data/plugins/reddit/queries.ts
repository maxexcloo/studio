import { api } from "../../../api/client.ts";
import type {
  RedditBookmark,
  RedditFeed,
  RedditPost,
  RedditPostMedia,
} from "../../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../cache/options.ts";

export type { RedditBookmark, RedditFeed, RedditPost, RedditPostMedia };

/** Every Reddit query sits under one root, which the plugin's events refresh. */
export const redditKeys = {
  all: ["plugin", "reddit"],
  bookmarks: ["plugin", "reddit", "bookmarks"],
  feeds: ["plugin", "reddit", "feeds"],
  listing: (path: string) => ["plugin", "reddit", "listing", path],
  metadata: (path: string) => ["plugin", "reddit", "metadata", path],
  post: (id: string) => ["plugin", "reddit", "post", id],
  site: ["plugin", "reddit", "site"],
} as const;

export const redditQueries = {
  /** A Redlib listing (`/r/pics/top?t=week`), page by page; posts without media are left out. */
  listing: (path: string) =>
    infiniteQueryOptions({
      getNextPageParam: (last: { next: string }) => last.next || undefined,
      initialPageParam: "",
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/reddit/listing", {
          query: { path, ...(pageParam && { after: pageParam }) },
          signal,
        }),
      queryKey: redditKeys.listing(path),
      staleTime: 5 * 60_000,
    }),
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
  /** Where browsers reach Studio's Redlib, for Open in Redlib; empty when it isn't offered. */
  site: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/reddit/site", { signal }),
      queryKey: redditKeys.site,
      staleTime: Infinity,
    }),
  /** The generation metadata (Automatic1111 or ComfyUI) a post's image carries, if any. */
  metadata: (path: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/reddit/metadata", { query: { path }, signal }),
      queryKey: redditKeys.metadata(path),
      staleTime: Infinity,
    }),
  /** One post, as a pasted link names it, with its comments, newest first. */
  post: (id: string, subreddit?: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/reddit/posts/{id}", {
          params: { id },
          query: subreddit ? { subreddit } : {},
          signal,
        }),
      queryKey: redditKeys.post(id),
      staleTime: 5 * 60_000,
    }),
};
