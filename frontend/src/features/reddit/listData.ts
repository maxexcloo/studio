// The account's Reddit lists: its feeds and its bookmarked subreddits and users.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "studio-web";
import { type RedditFeed, redditKeys, redditQueries } from "studio-web/reddit";

/** Most feeds an account keeps (internal/plugins/reddit/feeds.go). */
export const maxFeeds = 100;

export type Kind = "subreddit" | "user";
export type Member = { kind: Kind; name: string };
export const memberName = ({ kind, name }: Member) => `${kind === "user" ? "u" : "r"}/${name}`;
export const memberPath = ({ kind, name }: Member) =>
  kind === "user" ? `/user/${name}/submitted` : `/r/${name}`;

/** The account's feeds, saved whole, so a change sends every feed with that one changed. */
export function useRedditFeeds() {
  const client = useQueryClient();
  const items = useQuery(redditQueries.feeds()).data?.items ?? [];
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: (next: RedditFeed[]) =>
      api.request("PUT /api/plugins/reddit/feeds", { body: { feeds: next } }),
    onSuccess: (saved) => client.setQueryData(redditKeys.feeds, saved),
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/reddit/feeds/{id}", { params: { id } }),
  });
  const put = (feed: RedditFeed) =>
    save.mutateAsync([...items.filter(({ id }) => id !== feed.id), feed]);
  /** Saves the feed with these subreddits, or removes it once it has none. */
  const keep = (feed: RedditFeed, subreddits: string[]) =>
    subreddits.length ? void put({ ...feed, subreddits }) : remove.mutate(feed.id);
  return { items, save, put, remove, keep };
}

/** The account's bookmarked subreddits and users, the Subreddits and Users lists. */
export function useBookmarks() {
  const items = useQuery(redditQueries.bookmarks()).data?.items ?? [];
  const toggle = useMutation({
    mutationFn: ({ kind, name, saved }: Member & { saved: boolean }) => {
      const params = { id: name.toLowerCase(), kind };
      return saved
        ? api.request("DELETE /api/plugins/reddit/bookmarks/{kind}/{id}", { params })
        : api.request("PUT /api/plugins/reddit/bookmarks/{kind}/{id}", { params });
    },
  });
  const of = (kind: Kind) => items.filter((bookmark) => bookmark.kind === kind).map(({ id }) => id);
  return { of, toggle };
}
