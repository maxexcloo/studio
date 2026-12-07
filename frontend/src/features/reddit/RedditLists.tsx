import { ActionIcon, Text, Tooltip } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import { type RedditFeed, redditKeys, redditQueries } from "studio-web/reddit";

import { BrowserLists } from "../../ui/BrowserLists";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { RedditFeedDialog } from "./RedditFeedDialog";
import { feedPath, redlibPlace, redlibSubreddit, redlibUser } from "./redlib";

/** Most feeds an account keeps (internal/plugins/reddit/feeds.go). */
const maxFeeds = 100;

/** The account's feeds, saved whole, so a change sends every feed with that one changed. */
export function useRedditFeeds() {
  const client = useQueryClient();
  const feeds = useQuery(redditQueries.feeds());
  const items = feeds.data?.items ?? [];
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
  return { feeds, items, save, put, remove };
}

type Target = { kind: "subreddit" | "user"; name: string };
/** The page's user, or else its single subreddit, which can be bookmarked. */
function targetOf(path: string, author?: string): Target | undefined {
  const user = redlibUser(path) ?? author;
  if (user) return { kind: "user", name: user };
  const subreddit = redlibSubreddit(path);
  if (subreddit) return { kind: "subreddit", name: subreddit };
}

function useBookmarks() {
  const bookmarks = useQuery(redditQueries.bookmarks());
  const toggle = useMutation({
    mutationFn: ({ kind, name, saved }: Target & { saved: boolean }) => {
      const params = { id: name.toLowerCase(), kind };
      return saved
        ? api.request("DELETE /api/plugins/reddit/bookmarks/{kind}/{id}", { params })
        : api.request("PUT /api/plugins/reddit/bookmarks/{kind}/{id}", { params });
    },
  });
  const saved = (target: Target) =>
    Boolean(
      bookmarks.data?.items?.some(
        ({ kind, id }) => kind === target.kind && id === target.name.toLowerCase(),
      ),
    );
  return { bookmarks, toggle, saved };
}

/** Saves or removes the user or subreddit the page shows, or the author of the post it shows. */
export function RedditBookmarkToggle({ path, author }: { path: string; author?: string }) {
  const { bookmarks, toggle, saved } = useBookmarks();
  const target = targetOf(path, author);
  if (!target) return null;
  const name = `${target.kind === "user" ? "u" : "r"}/${target.name}`;
  const isSaved = saved(target);
  const Icon =
    target.kind === "user"
      ? isSaved
        ? icons.bookmarkedUser
        : icons.bookmarkUser
      : isSaved
        ? icons.bookmarkedFeed
        : icons.bookmarkFeed;
  return (
    <Tooltip label={isSaved ? `Remove ${name}` : `Bookmark ${name}`}>
      <ActionIcon
        variant={isSaved ? "light" : "subtle"}
        color={isSaved ? undefined : "gray"}
        aria-label={`Bookmark ${name}`}
        aria-pressed={isSaved}
        disabled={!bookmarks.data || toggle.isPending}
        onClick={() => toggle.mutate({ ...target, saved: isSaved })}
      >
        <Icon size={18} />
      </ActionIcon>
    </Tooltip>
  );
}

/**
 * Lists: the front page, each feed (its subreddits, Open, Edit and Remove), then the bookmarked
 * subreddits and users. New Feed leads while the account has room for one.
 */
export function RedditLists({ path, onOpen }: { path: string; onOpen: (path: string) => void }) {
  const { items: feeds, put, save, remove } = useRedditFeeds();
  const { bookmarks, toggle } = useBookmarks();
  const [editing, setEditing] = useState<RedditFeed | "new">();
  const [removing, setRemoving] = useState<RedditFeed>();
  const byName = <T extends { name: string }>(list: T[]) =>
    list.sort((a, b) => a.name.localeCompare(b.name));
  const place = redlibPlace(path);
  const base = place?.base.toLowerCase();
  const user = redlibUser(path)?.toLowerCase();
  const subreddit = redlibSubreddit(path);
  const saved = (kind: "subreddit" | "user", title: string) => {
    const entries = byName(
      (bookmarks.data?.items ?? [])
        .filter((bookmark) => bookmark.kind === kind)
        .map(({ id }) => ({
          id,
          name: `${kind === "user" ? "u" : "r"}/${id}`,
          current: (kind === "user" ? user : subreddit) === id,
          onOpen: () => onOpen(kind === "user" ? `/user/${id}/submitted` : `/r/${id}`),
          onRemove: () => toggle.mutate({ kind, name: id, saved: true }),
        })),
    );
    return { id: kind, name: title, entries, current: entries.some((entry) => entry.current) };
  };
  const lists = [
    {
      id: "front",
      name: "Front Page",
      current: place?.kind === "front",
      onOpen: () => onOpen("/"),
    },
    ...byName([...feeds]).map((feed) => ({
      id: `feed:${feed.id}`,
      name: feed.name,
      current: base === feedPath(feed).toLowerCase(),
      onOpen: () => onOpen(feedPath(feed)),
      actions: [
        { label: "Edit", onClick: () => setEditing(feed) },
        { label: "Remove", color: "red" as const, onClick: () => setRemoving(feed) },
      ],
      entries: (feed.subreddits ?? []).map((name) => ({
        id: name,
        name: `r/${name}`,
        current: subreddit === name,
        onOpen: () => onOpen(`/r/${name}`),
        onRemove: () => {
          const rest = (feed.subreddits ?? []).filter((other) => other !== name);
          if (rest.length) void put({ ...feed, subreddits: rest });
          else remove.mutate(feed.id);
        },
      })),
    })),
    saved("subreddit", "Subreddits"),
    saved("user", "Users"),
  ];
  return (
    <>
      <BrowserLists
        lists={lists}
        pending={save.isPending || remove.isPending || toggle.isPending}
        leading={
          feeds.length < maxFeeds
            ? { label: "New Feed", onClick: () => setEditing("new") }
            : undefined
        }
      />
      {editing && (
        <RedditFeedDialog
          feed={editing === "new" ? undefined : editing}
          names={feeds.filter((feed) => feed !== editing).map(({ name }) => name)}
          save={save}
          onSave={async (feed) => {
            await put(feed);
            setEditing(undefined);
            if (editing === "new") onOpen(feedPath(feed));
          }}
          onClose={() => setEditing(undefined)}
        />
      )}
      <ConfirmDialog
        opened={Boolean(removing)}
        title="Remove Feed"
        action="Remove"
        pending={remove.isPending}
        onConfirm={() =>
          removing &&
          remove.mutate(removing.id, {
            onSuccess: () => {
              if (base === feedPath(removing).toLowerCase()) onOpen("/");
              setRemoving(undefined);
            },
          })
        }
        onClose={() => setRemoving(undefined)}
      >
        <Text size="sm">Remove {removing?.name} from your Reddit feeds.</Text>
      </ConfirmDialog>
    </>
  );
}
