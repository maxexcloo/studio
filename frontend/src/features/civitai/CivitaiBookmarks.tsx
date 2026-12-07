import { ActionIcon, Tooltip } from "@mantine/core";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "studio-web";
import { civitaiKeys, civitaiQueries } from "studio-web/civitai";

import { BrowserLists } from "../../ui/BrowserLists";
import { icons } from "../../ui/icons";
import {
  type CivitaiPage,
  type CivitaiSearch,
  civitaiPage,
  civitaiPath,
  civitaiSavedPage,
  isCivitaiItem,
} from "./civitai";

/** Most pages an account keeps (internal/plugins/civitai/pages.go). */
const maxPages = 100;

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

/** The account's saved creators and searches, each with the listing its path opens. */
function useCivitaiPages() {
  const client = useQueryClient();
  const pages = useQuery(civitaiQueries.pages());
  const items = (pages.data?.items ?? []).flatMap((saved) => {
    const page = civitaiPage(saved.path);
    return page && !isCivitaiItem(page) ? [{ ...saved, page, path: civitaiPath(page) }] : [];
  });
  const save = useMutation({
    mutationFn: (body: { name: string; path: string }) =>
      api.request("PUT /api/plugins/civitai/pages/{id}", {
        params: { id: crypto.randomUUID() },
        body,
      }),
    onSuccess: (saved) => client.setQueryData(civitaiKeys.pages, saved),
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/civitai/pages/{id}", { params: { id } }),
  });
  return { pages, items, save, remove };
}

/** The toggle that saves or removes the creator or search the listing shows. */
export function CivitaiPageToggle({ page }: { page: CivitaiSearch }) {
  const { pages, items, save, remove } = useCivitaiPages();
  const target = civitaiSavedPage(page);
  if (!target) return null;
  const saved = items.find(({ path }) => path === target.path);
  const Icon = target.creator
    ? saved
      ? icons.bookmarkedUser
      : icons.bookmarkUser
    : saved
      ? icons.bookmarkedFeed
      : icons.bookmarkFeed;
  return (
    <Tooltip label={saved ? `Remove ${saved.name}` : `Bookmark ${target.name}`}>
      <ActionIcon
        variant={saved ? "light" : "subtle"}
        color={saved ? undefined : "gray"}
        aria-label={`Bookmark ${target.name}`}
        aria-pressed={Boolean(saved)}
        disabled={
          !pages.data || save.isPending || remove.isPending || (!saved && items.length >= maxPages)
        }
        onClick={() =>
          saved ? remove.mutate(saved.id) : save.mutate({ name: target.name, path: target.path })
        }
      >
        <Icon size={18} />
      </ActionIcon>
    </Tooltip>
  );
}

/** The account's saved models, media, creators and searches as Lists, by name. */
export function CivitaiBookmarks({
  current,
  onPage,
}: {
  /** The page shown, which the lists mark. */
  current?: CivitaiPage;
  onPage: (page: CivitaiPage) => void;
}) {
  const bookmarks = useQuery(civitaiQueries.bookmarks());
  const pages = useCivitaiPages();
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
  const shown = current && !isCivitaiItem(current) ? civitaiPath(current) : undefined;
  const saved = (
    [
      ["creators", "Creators", true],
      ["searches", "Searches", false],
    ] as const
  ).map(([id, name, creator]) => {
    const entries = pages.items
      .filter(({ page }) => Boolean(page.username) === creator)
      .map((saved) => ({
        id: saved.id,
        name: saved.name,
        current: saved.path === shown,
        onOpen: () => onPage(saved.page),
        onRemove: () => pages.remove.mutate(saved.id),
      }));
    return { id, name, entries, current: entries.some((entry) => entry.current) };
  });
  return (
    <BrowserLists
      lists={[...lists, ...saved]}
      pending={remove.isPending || pages.remove.isPending}
    />
  );
}
