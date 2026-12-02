import { ActionIcon, Menu, Tooltip } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";

import {
  type CivitaiBookmark,
  type CivitaiPage,
  civitaiBookmarkTarget,
  civitaiPage,
  maxCivitaiBookmarks,
} from "../../../../shared/civitai";
import { menuWidth } from "../../theme";
import { icons } from "../../ui/icons";
import { ChosenMark } from "../../ui/NameWithFlags";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { preferencesQuery, useSavePreferences } from "../settings/accountPreferences";

/**
 * The account's saved Civitai creators and searches, and the toggle that saves or removes what the
 * page shows (`target`).
 */
export function CivitaiBookmarks({
  target,
  current,
  onPage,
}: {
  target?: ReturnType<typeof civitaiBookmarkTarget>;
  /** The path shown, which the list marks. */
  current: string;
  onPage: (page: CivitaiPage) => void;
}) {
  const preferences = useQuery(preferencesQuery);
  const bookmarks = preferences.data?.preferences.civitaiBookmarks ?? [];
  const save = useSavePreferences();
  const saved = target && bookmarks.find((bookmark) => bookmark.path === target.path);
  const change = (next: CivitaiBookmark[]) =>
    save.mutate({ civitaiBookmarks: next, previousCivitaiBookmarks: bookmarks });
  const groups = [
    { label: "Creators", creator: true },
    { label: "Searches", creator: false },
  ].map(({ label, creator }) => ({
    label,
    items: bookmarks
      .filter((bookmark) => {
        const page = civitaiPage(bookmark.path);
        return page?.view !== "model" && Boolean(page?.username) === creator;
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  }));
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
      <Menu position="bottom-end" width={menuWidth}>
        <PopupTooltip label="Bookmarks">
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label="Bookmarks"
              disabled={!bookmarks.length}
            >
              <icons.bookmarks size={18} />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
          {groups
            .filter(({ items }) => items.length)
            .map(({ label, items }) => (
              <Fragment key={label}>
                <Menu.Label>{label}</Menu.Label>
                {items.map((bookmark) => (
                  <Menu.Item
                    key={bookmark.id}
                    rightSection={<ChosenMark chosen={bookmark.path === current} />}
                    onClick={() => onPage(civitaiPage(bookmark.path)!)}
                  >
                    {bookmark.name}
                  </Menu.Item>
                ))}
              </Fragment>
            ))}
        </Menu.Dropdown>
      </Menu>
    </>
  );
}
