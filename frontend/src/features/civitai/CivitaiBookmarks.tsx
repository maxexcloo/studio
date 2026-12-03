import { ActionIcon, Tooltip } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";

import {
  type CivitaiBookmark,
  type CivitaiPage,
  civitaiBookmarkTarget,
  civitaiPage,
  maxCivitaiBookmarks,
} from "../../../../shared/civitai";
import { BrowserLists } from "../../ui/BrowserLists";
import { icons } from "../../ui/icons";
import { preferencesQuery, useSavePreferences } from "../settings/accountPreferences";

/**
 * The toggle that saves or removes what the page shows (`target`), and the account's saved
 * Civitai creators and searches as Lists.
 */
export function CivitaiBookmarks({
  target,
  current,
  onPage,
}: {
  target?: ReturnType<typeof civitaiBookmarkTarget>;
  /** The path shown, which the lists mark. */
  current: string;
  onPage: (page: CivitaiPage) => void;
}) {
  const preferences = useQuery(preferencesQuery);
  const bookmarks = preferences.data?.preferences.civitaiBookmarks ?? [];
  const save = useSavePreferences();
  const saved = target && bookmarks.find((bookmark) => bookmark.path === target.path);
  const change = (next: CivitaiBookmark[]) =>
    save.mutate({ civitaiBookmarks: next, previousCivitaiBookmarks: bookmarks });
  const lists = [
    { name: "Creators", creator: true },
    { name: "Searches", creator: false },
  ].map(({ name, creator }) => {
    const entries = bookmarks
      .filter((bookmark) => {
        const page = civitaiPage(bookmark.path);
        return page?.view !== "model" && Boolean(page?.username) === creator;
      })
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((bookmark) => ({
        id: bookmark.id,
        name: bookmark.name,
        current: bookmark.path === current,
        onOpen: () => onPage(civitaiPage(bookmark.path)!),
        onRemove: () => change(bookmarks.filter((other) => other !== bookmark)),
      }));
    return { id: name, name, entries, current: entries.some((entry) => entry.current) };
  });
  const Icon = target?.creator
    ? saved
      ? icons.bookmarkedUser
      : icons.bookmarkUser
    : saved
      ? icons.bookmarkedFeed
      : icons.bookmarkFeed;
  return (
    <>
      {target && (
        <Tooltip label={saved ? `Remove ${target.name}` : `Bookmark ${target.name}`}>
          <ActionIcon
            variant={saved ? "light" : "subtle"}
            color={saved ? undefined : "gray"}
            aria-label={`Bookmark ${target.name}`}
            aria-pressed={Boolean(saved)}
            disabled={
              !preferences.data ||
              save.isPending ||
              (!saved && bookmarks.length >= maxCivitaiBookmarks)
            }
            onClick={() =>
              change(
                saved
                  ? bookmarks.filter((bookmark) => bookmark !== saved)
                  : [
                      ...bookmarks,
                      { id: crypto.randomUUID(), name: target.name, path: target.path },
                    ],
              )
            }
          >
            <Icon size={18} />
          </ActionIcon>
        </Tooltip>
      )}
      <BrowserLists lists={lists} pending={save.isPending} />
    </>
  );
}
