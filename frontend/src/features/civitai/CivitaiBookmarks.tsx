import { ActionIcon, Tooltip } from "@mantine/core";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { api } from "studio-web";
import { civitaiQueries } from "studio-web/civitai";

import type { CivitaiPage } from "../../../shared/civitai";
import { BrowserLists } from "../../ui/BrowserLists";
import { icons } from "../../ui/icons";

type Kind = "media" | "model";
export type CivitaiBookmarkTarget = { kind: Kind; id: number; name: string };

/** Saves or removes a model or an image or video; the bookmark event refreshes every device. */
export function useCivitaiBookmark(target?: CivitaiBookmarkTarget) {
  const bookmarks = useQuery(civitaiQueries.bookmarks());
  const saved = Boolean(
    target &&
    bookmarks.data?.items?.some(({ kind, id }) => kind === target.kind && id === target.id),
  );
  const toggle = useMutation({
    mutationFn: ({ kind, id }: CivitaiBookmarkTarget) => {
      const params = { id: String(id), kind };
      return saved
        ? api.request("DELETE /api/plugins/civitai/bookmarks/{kind}/{id}", { params })
        : api.request("PUT /api/plugins/civitai/bookmarks/{kind}/{id}", { params });
    },
  });
  return { bookmarks, saved, toggle };
}

/** The toggle that saves or removes what the page shows. */
export function CivitaiBookmarkToggle({ target }: { target: CivitaiBookmarkTarget }) {
  const { bookmarks, saved, toggle } = useCivitaiBookmark(target);
  const Icon = saved ? icons.bookmarkedFeed : icons.bookmarkFeed;
  return (
    <Tooltip label={saved ? `Remove ${target.name}` : `Bookmark ${target.name}`}>
      <ActionIcon
        variant={saved ? "light" : "subtle"}
        color={saved ? undefined : "gray"}
        aria-label={`Bookmark ${target.name}`}
        aria-pressed={saved}
        disabled={!bookmarks.data || toggle.isPending}
        onClick={() => toggle.mutate(target)}
      >
        <Icon size={18} />
      </ActionIcon>
    </Tooltip>
  );
}

/** The account's saved models and media as Lists, models by name. */
export function CivitaiBookmarks({
  current,
  onPage,
}: {
  /** The page shown, which the lists mark. */
  current?: CivitaiPage;
  onPage: (page: CivitaiPage) => void;
}) {
  const bookmarks = useQuery(civitaiQueries.bookmarks());
  const remove = useMutation({
    mutationFn: ({ kind, id }: { kind: Kind; id: number }) =>
      api.request("DELETE /api/plugins/civitai/bookmarks/{kind}/{id}", {
        params: { id: String(id), kind },
      }),
  });
  const items = bookmarks.data?.items ?? [];
  const models = useQueries({
    queries: items
      .filter(({ kind }) => kind === "model")
      .map(({ id }) => ({ ...civitaiQueries.model(id), retry: false })),
  });
  const name = (kind: string, id: number) =>
    kind === "model"
      ? (models.find(({ data }) => data?.id === id)?.data?.name ?? `Model ${id}`)
      : `Media ${id}`;
  const lists = (
    [
      ["model", "Models"],
      ["media", "Media"],
    ] as const
  ).map(([kind, title]) => {
    const entries = items
      .filter((bookmark) => bookmark.kind === kind)
      .map(({ id }) => ({
        id: String(id),
        name: name(kind, id),
        current: current?.view === kind && current.id === id,
        onOpen: () => onPage({ view: kind, id, ratings: [] }),
        onRemove: () => remove.mutate({ kind, id }),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { id: kind, name: title, entries, current: entries.some((entry) => entry.current) };
  });
  return <BrowserLists lists={lists} pending={remove.isPending} />;
}
