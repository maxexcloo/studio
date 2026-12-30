import { useMutation } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type {
  RedditBookmark,
  RedditComment,
  RedditFeed,
  RedditPost,
  RedditPostMedia,
  RedditSubredditInfo,
} from "../../api/types.gen";
import { infiniteQueryOptions, queryOptions } from "../../data/cache/options";
import { optimistic, queryClient } from "../../queries/client/client";
import { useObserved, useObservedPages } from "../../queries/client/observed";

export type {
  RedditBookmark,
  RedditComment,
  RedditFeed,
  RedditPost,
  RedditPostMedia,
  RedditSubredditInfo,
};

/** The orders Redlib sorts a post's comments in, besides best. */
export type CommentSort = "top" | "new" | "controversial" | "old" | "qa";

export const redditKeys = {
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

/** A Reddit listing path such as `/r/EarthPorn/top?t=week`, paged by `after`. */
export const useRedditListing = (path: () => string, enabled: () => boolean = () => true) =>
  useObservedPages(() => ({ ...redditQueries.listing(path()), enabled: enabled() }));
export const useRedditPost = (
  post: () => { id: string; subreddit?: string } | undefined,
  enabled: () => boolean = () => true,
  sort: () => CommentSort | undefined = () => undefined,
) =>
  useObserved(() => ({
    ...redditQueries.post(post()?.id ?? "", post()?.subreddit, sort()),
    enabled: !!post() && enabled(),
  }));
/** A user's comments, page by page, while `name` is set. */
export const useRedditUserComments = (name: () => string | undefined) =>
  useObservedPages(() => ({ ...redditQueries.userComments(name() ?? ""), enabled: !!name() }));
/** The post a Reddit share link points to, which only Reddit's redirect names. */
export const useResolveShare = () =>
  useMutation(() => ({
    mutationFn: (query: { code: string; subreddit: string }) =>
      api.request("GET /api/plugins/reddit/share", { query }),
  }));
/** The generation metadata a post's image carries, once the image is open. */
export const useRedditMetadata = (path: () => string | undefined) =>
  useObserved(() => ({ ...redditQueries.metadata(path() ?? ""), enabled: !!path() }));
export const useRedditFeeds = () =>
  useObserved(() => ({ ...redditQueries.feeds(), select: (r) => r.items ?? [] }));
/** Saves the account's feeds in the order given, showing them at once. */
export const useSaveFeeds = () => {
  const save = useMutation(() => ({
    mutationFn: (feeds: RedditFeed[]) =>
      api.request("PUT /api/plugins/reddit/feeds", {
        body: { feeds: feeds.map((f) => ({ ...f, subreddits: f.subreddits ?? [] })) },
      }),
    onSuccess: (r) => queryClient.setQueryData(redditKeys.feeds, r),
  }));
  return optimistic(save, (feeds) => {
    const before = queryClient.getQueryData(redditQueries.feeds().queryKey);
    queryClient.setQueryData(redditQueries.feeds().queryKey, { items: feeds });
    return () => queryClient.setQueryData(redditQueries.feeds().queryKey, before);
  });
};
export const useRedditSite = () => useObserved(() => redditQueries.site());
/** Subreddits matching what is typed, kept from the last letters until these answer. */
export const useRedditSubreddits = (q: () => string) =>
  useObserved(() => ({
    ...redditQueries.subreddits(q()),
    enabled: q().length > 1,
    placeholderData: (last) => last,
    select: (r) => r.items ?? [],
  }));
export const useRedditBookmarks = () =>
  useObserved(() => ({ ...redditQueries.bookmarks(), select: (r) => r.items ?? [] }));
const editBookmarks = (edit: (items: RedditBookmark[]) => RedditBookmark[]) => {
  const { queryKey } = redditQueries.bookmarks();
  const before = queryClient.getQueryData(queryKey);
  queryClient.setQueryData(queryKey, { items: edit(before?.items ?? []) });
  return () => queryClient.setQueryData(queryKey, before);
};
const refreshBookmarks = () => queryClient.invalidateQueries({ queryKey: redditKeys.bookmarks });
/** Saves a post to a collection, or a subreddit or user to the lists, showing it at once. */
export const useRedditSave = () =>
  optimistic(
    useMutation(() => ({
      mutationFn: (v: {
        kind: string;
        id: string;
        list?: string;
        post?: RedditPost;
        prompt?: string;
      }) =>
        api.request("PUT /api/plugins/reddit/bookmarks/{kind}/{id}", {
          params: { kind: v.kind, id: v.id },
          query: v.list ? { list: v.list } : {},
          body: v.post ? { post: { ...v.post, media: v.post.media ?? [] }, prompt: v.prompt } : {},
        }),
      onSettled: refreshBookmarks,
    })),
    (v) =>
      editBookmarks((items) => [
        { kind: v.kind, id: v.id, list: v.list ?? "Liked", post: v.post, savedAt: Date.now() },
        ...items.filter(
          (b) => b.kind !== v.kind || b.id !== v.id || b.list !== (v.list ?? "Liked"),
        ),
      ]),
  );
/** Unlikes a post or unfollows a subreddit or user; given a collection, a post leaves only that and stays liked. */
export const useRedditUnsave = () =>
  optimistic(
    useMutation(() => ({
      mutationFn: (v: { kind: string; id: string; list?: string }) =>
        api.request("DELETE /api/plugins/reddit/bookmarks/{kind}/{id}", {
          params: { kind: v.kind, id: v.id },
          query: v.list ? { list: v.list } : {},
        }),
      onSettled: refreshBookmarks,
    })),
    (v) =>
      editBookmarks((items) => {
        const gone = (b: RedditBookmark) =>
          b.kind === v.kind && b.id === v.id && (!v.list || b.list === v.list);
        const kept = items.filter((b) => !gone(b));
        const left = v.list && items.find(gone);
        return left && !kept.some((b) => b.kind === v.kind && b.id === v.id && b.list === "Liked")
          ? [{ ...left, list: "Liked" }, ...kept]
          : kept;
      }),
  );
export const useRenameCollection = () =>
  optimistic(
    useMutation(() => ({
      mutationFn: (v: { from: string; name: string }) =>
        api.request("PUT /api/plugins/reddit/collections/{name}", {
          params: { name: v.from },
          body: { name: v.name },
        }),
      onSettled: refreshBookmarks,
    })),
    (v) =>
      editBookmarks((items) => items.map((b) => (b.list === v.from ? { ...b, list: v.name } : b))),
  );
export const useDeleteCollection = () =>
  useMutation(() => ({
    mutationFn: (name: string) =>
      api.request("DELETE /api/plugins/reddit/collections/{name}", { params: { name } }),
    onSettled: refreshBookmarks,
  }));
/** Saves one image or video of a post to Uploads, in the post's run. */
export const importRedditMedia = (p: RedditPost, index: number) =>
  api.request("POST /api/plugins/reddit/posts/{id}/import", {
    params: { id: p.id },
    body: { index, subreddit: p.subreddit },
  });
