import { api } from "../../../api/client.ts";
import type {
  RedditBookmark,
  RedditComment,
  RedditFeed,
  RedditPost,
  RedditPostMedia,
  RedditSubredditInfo,
} from "../../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../cache/options.ts";

export type {
  RedditBookmark,
  RedditComment,
  RedditFeed,
  RedditPost,
  RedditPostMedia,
  RedditSubredditInfo,
};

/** Every Reddit query sits under one root, which the plugin's events refresh. */
/** The orders Redlib sorts a post's comments in, besides best. */
export type CommentSort = "top" | "new" | "controversial" | "old" | "qa";

export const redditKeys = {
  all: ["plugin", "reddit"],
  bookmarks: ["plugin", "reddit", "bookmarks"],
  feeds: ["plugin", "reddit", "feeds"],
  listing: (path: string) => ["plugin", "reddit", "listing", path],
  userComments: (name: string) => ["plugin", "reddit", "user-comments", name],
  metadata: (path: string) => ["plugin", "reddit", "metadata", path],
  post: (id: string) => ["plugin", "reddit", "post", id],
  site: ["plugin", "reddit", "site"],
  status: (name: string) => ["plugin", "reddit", "status", name],
  subreddits: (q: string) => ["plugin", "reddit", "subreddits", q],
} as const;

export const redditQueries = {
  /** A Redlib listing (`/r/pics/top?t=week`), page by page. */
  listing: (path: string) =>
    infiniteQueryOptions({
      getNextPageParam: (last: { next: string }) => last.next || undefined,
      initialPageParam: "",
      queryFn: ({ pageParam }) =>
        api.request("GET /api/plugins/reddit/listing", {
          query: { path, ...(pageParam && { after: pageParam }) },
        }),
      queryKey: redditKeys.listing(path),
      // Long enough to leave for Studio and come back to the same posts; Refresh asks again.
      staleTime: 30 * 60_000,
      gcTime: 60 * 60_000,
    }),
  /** A user's comments, newest first, each with the post it answers, page by page. */
  userComments: (name: string) =>
    infiniteQueryOptions({
      getNextPageParam: (last: { next?: string }) => last.next || undefined,
      initialPageParam: "",
      queryFn: ({ pageParam }) =>
        api.request("GET /api/plugins/reddit/users/{name}/comments", {
          params: { name },
          query: pageParam ? { after: pageParam } : {},
        }),
      queryKey: redditKeys.userComments(name),
      staleTime: 30 * 60_000,
    }),
  /** The account's saved posts, by collection, subreddits and users, newest first. */
  bookmarks: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/reddit/bookmarks"),
      queryKey: redditKeys.bookmarks,
    }),
  feeds: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/reddit/feeds"),
      queryKey: redditKeys.feeds,
    }),
  /** The Redlib Open on Reddit opens; empty opens reddit.com. */
  site: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/reddit/site"),
      queryKey: redditKeys.site,
      staleTime: Infinity,
    }),
  /** The generation metadata (Automatic1111 or ComfyUI) a post's image carries, if any. */
  metadata: (path: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/reddit/metadata", { query: { path } }),
      queryKey: redditKeys.metadata(path),
      staleTime: Infinity,
    }),
  /** Subreddits matching a few typed letters, best first. */
  subreddits: (q: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/reddit/subreddits", { query: { q } }),
      queryKey: redditKeys.subreddits(q),
      staleTime: Infinity,
    }),
  /** Whether a subreddit still lists: available, banned, private, restricted or unknown. */
  status: (name: string) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/reddit/subreddits/{name}/status", { params: { name } }),
      queryKey: redditKeys.status(name),
      staleTime: 15 * 60_000,
    }),
  /** One post, as a pasted link names it, with its comments, threaded best first unless `sort` says. */
  post: (id: string, subreddit?: string, sort?: CommentSort) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/reddit/posts/{id}", {
          params: { id },
          query: { ...(subreddit && { subreddit }), ...(sort && { sort }) },
        }),
      queryKey: sort ? [...redditKeys.post(id), sort] : redditKeys.post(id),
      staleTime: 5 * 60_000,
    }),
};
