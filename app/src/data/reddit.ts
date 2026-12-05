// Reddit through Studio's plugin: the account's feeds (each a combined listing of subreddits, or one
// user's posts), single subreddits and users, search, importing a post's media and a prompt that
// recreates its image. The feeds event keeps every device's list current.
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api, useStudioEvent } from "studio-web";
import type { RedditFeed, RedditPost, RedditSubredditState } from "studio-web/types";

export type { RedditFeed, RedditPost };

/** What the browser lists: a saved feed, one subreddit or one user. */
export type RedditSource =
  | { id: string; kind: "feed" }
  | { kind: "subreddit"; name: string }
  | { kind: "user"; name: string };

export type RedditBrowse = { period: string; q: string; sort: string; source?: RedditSource };

const keys = {
  feeds: ["plugin", "reddit", "feeds"],
  posts: (browse: RedditBrowse) => ["plugin", "reddit", "posts", browse],
  post: (id: string) => ["plugin", "reddit", "post", id],
  status: (name: string) => ["plugin", "reddit", "status", name],
} as const;

export function useFeeds() {
  const client = useQueryClient();
  const feeds = useQuery({
    queryFn: ({ signal }) => api.request("GET /api/plugins/reddit/feeds", { signal }),
    queryKey: keys.feeds,
  });
  useStudioEvent("reddit.feeds.changed", () => {
    void client.invalidateQueries({ queryKey: keys.feeds });
  });
  const write = (saved: { items: RedditFeed[] | null }) => client.setQueryData(keys.feeds, saved);
  /** Studio replaces the whole list, so a save sends every feed with this one changed. */
  const save = useMutation({
    mutationFn: (feed: RedditFeed) => {
      const others = (feeds.data?.items ?? []).filter((each) => each.id !== feed.id);
      return api.request("PUT /api/plugins/reddit/feeds", { body: { feeds: [...others, feed] } });
    },
    onSuccess: write,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/reddit/feeds/{id}", { params: { id } }),
    onSettled: () => client.invalidateQueries({ queryKey: keys.feeds }),
  });
  return { ...feeds, items: feeds.data?.items ?? [], remove, save };
}

/** A new feed's ID from its name, unique enough to never meet another of the account's. */
export const feedId = (name: string) =>
  `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "feed"
  }-${Date.now().toString(36)}`;

/** Subreddit names as Studio keeps them: lower case, without "r/", once each. */
export const subredditsOf = (text: string) => [
  ...new Set(
    text
      .split(/[\s,]+/)
      .map((name) =>
        name
          .trim()
          .replace(/^\/?r\//i, "")
          .toLowerCase(),
      )
      .filter(Boolean),
  ),
];

/** Rising exists only for subreddits; Top and Controversial take a period. */
export const SORTS = ["new", "hot", "top", "rising", "controversial"] as const;
export const periodApplies = (sort: string) => sort === "top" || sort === "controversial";

function request(browse: RedditBrowse, after: string | undefined, signal: AbortSignal) {
  const { period, q, sort, source } = browse;
  const query = { after, sort, ...(periodApplies(sort) ? { period } : {}) };
  if (q.trim())
    return api.request("GET /api/plugins/reddit/search", {
      query: {
        ...query,
        q: q.trim(),
        ...(source?.kind === "subreddit" ? { subreddit: source.name } : {}),
      },
      signal,
    });
  if (source?.kind === "feed")
    return api.request("GET /api/plugins/reddit/feeds/{id}/posts", {
      params: { id: source.id },
      query,
      signal,
    });
  if (source?.kind === "user")
    return api.request("GET /api/plugins/reddit/users/{name}", {
      params: { name: source.name },
      query,
      signal,
    });
  return api.request("GET /api/plugins/reddit/subreddits/{name}", {
    params: { name: source?.name ?? "" },
    query,
    signal,
  });
}

export function usePosts(browse: RedditBrowse) {
  const enabled = !!browse.source || browse.q.trim() !== "";
  const list = useInfiniteQuery({
    enabled,
    getNextPageParam: (last: { after: string }) => last.after || undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => request(browse, pageParam, signal),
    queryKey: keys.posts(browse),
  });
  return { ...list, enabled, items: (list.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

export const usePost = (id: string) =>
  useQuery({
    queryFn: ({ signal }) =>
      api.request("GET /api/plugins/reddit/posts/{id}", { params: { id }, signal }),
    queryKey: keys.post(id),
  });

/** Whether each subreddit can be browsed: available, banned, private, restricted or unknown. */
export function useAvailability(names: string[]) {
  return useQueries({
    queries: names.map((name) => ({
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.request("GET /api/plugins/reddit/subreddits/{name}/status", {
          params: { name },
          signal,
        }),
      queryKey: keys.status(name),
      staleTime: 15 * 60_000,
    })),
  }).map((result, index) => ({ name: names[index]!, status: result.data?.status }));
}

/** Copies one of a post's media into the gallery; Studio's media event shows it there. */
export const importPost = (id: string, index: number) =>
  api.request("POST /api/plugins/reddit/posts/{id}/import", { body: { index }, params: { id } });

/** A vision model's prompt for a post's one image. */
export const recreatePost = (id: string) =>
  api.request("POST /api/plugins/reddit/posts/{id}/recreate", { params: { id } });

/** The post's image for a tile: its first image, else its first media. */
export const coverOf = (post: RedditPost) =>
  post.media?.find((asset) => asset.kind === "image") ?? post.media?.[0];

/** Recreate takes a post with exactly one image. */
export const recreatable = (post: RedditPost) =>
  post.media?.length === 1 && post.media[0]?.kind === "image";

/** How each subreddit state reads: a label and status dot, and why browsing shows nothing. */
export const AVAILABILITY: Record<
  RedditSubredditState,
  { label: string; reason?: string; tone: "bad" | "ok" | "warn" }
> = {
  available: { label: "Available", tone: "ok" },
  banned: { label: "Banned", reason: "is banned", tone: "bad" },
  missing: { label: "Not Found", reason: "doesn't exist", tone: "bad" },
  private: { label: "Private", reason: "is private", tone: "bad" },
  quarantined: { label: "Quarantined", reason: "is quarantined", tone: "warn" },
  "rate-limited": { label: "Rate Limited", reason: "is rate limited by Reddit", tone: "warn" },
  restricted: { label: "Restricted", reason: "is restricted", tone: "warn" },
  unauthorised: {
    label: "Not Authorised",
    reason: "needs Reddit access Studio lacks",
    tone: "bad",
  },
  unavailable: { label: "Unavailable", reason: "is unavailable", tone: "bad" },
  unknown: { label: "Unknown", tone: "warn" },
};
