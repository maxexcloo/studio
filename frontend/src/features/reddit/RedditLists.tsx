import { ActionIcon, Button, Menu, Text } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { RedditFeed } from "studio-web/reddit";

import { iconSizes } from "../../theme";
import { OptionsMenu } from "../../ui/ActionMenu";
import type { Action } from "../../ui/actions";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { usePhone } from "../../ui/usePhone";
import {
  type Kind,
  type Member,
  maxFeeds,
  memberName,
  memberPath,
  useBookmarks,
  useRedditFeeds,
} from "./listData";
import { RedditFeedDialog } from "./RedditFeedDialog";
import { feedPath, redlibPlace, redlibSubreddit, redlibUser } from "./redlib";

/**
 * Reddit's lists: the header's place menu (Front Page, each feed and the Subreddits and Users
 * lists, which open into their members, then New Feed…), and beside it Add to List for the
 * subreddit or user the page shows. A list holding that member offers to remove it.
 */
export function useRedditLists({
  path,
  author,
  name,
  onOpen,
}: {
  path: string;
  /** The author of the post shown. */
  author?: string;
  /** What the page is, naming the place menu. */
  name: string;
  onOpen: (path: string) => void;
}): { where: ReactNode; add: ReactNode; dialogs: ReactNode } {
  const phone = usePhone();
  const feeds = useRedditFeeds();
  const bookmarks = useBookmarks();
  const [editing, setEditing] = useState<RedditFeed | { subreddits: string[] }>();
  const [removing, setRemoving] = useState<RedditFeed>();
  const base = redlibPlace(path)?.base.toLowerCase();
  const pageUser = redlibUser(path)?.toLowerCase();
  const pageSubreddit = redlibSubreddit(path);
  const user = pageUser ?? author?.toLowerCase();
  const member: Member | undefined = user
    ? { kind: "user", name: user }
    : pageSubreddit
      ? { kind: "subreddit", name: pageSubreddit }
      : undefined;
  const shown = (each: Member) =>
    (each.kind === "user" ? pageUser : pageSubreddit) === each.name.toLowerCase();
  const pending = feeds.save.isPending || feeds.remove.isPending || bookmarks.toggle.isPending;
  const sorted = [...feeds.items].sort((a, b) => a.name.localeCompare(b.name));
  const membersOf = (feed: RedditFeed): Member[] =>
    feed.user
      ? [{ kind: "user", name: feed.user }]
      : (feed.subreddits ?? []).map((name) => ({ kind: "subreddit", name }));
  const holds = (feed: RedditFeed, each: Member) =>
    membersOf(feed).some(
      (other) => other.kind === each.kind && other.name.toLowerCase() === each.name.toLowerCase(),
    );
  const open = (id: string, label: string, to: string, selected: boolean): Action => ({
    id,
    label,
    selected,
    onClick: () => onOpen(to),
  });
  const members = (id: string, list: Member[]) =>
    list.map((each) => open(`${id}:${each.name}`, memberName(each), memberPath(each), shown(each)));
  const feedList = (feed: RedditFeed): Action => ({
    id: `feed:${feed.id}`,
    label: feed.name,
    icon: icons.bookmarkedFeed,
    menu: [
      [open(`open:${feed.id}`, "Open Feed", feedPath(feed), base === feedPath(feed).toLowerCase())],
      members(feed.id, membersOf(feed)),
      [
        {
          id: `edit:${feed.id}`,
          label: "Edit",
          disabled: pending,
          onClick: () => setEditing(feed),
        },
        ...(member && !feed.user && holds(feed, member)
          ? [
              {
                id: `drop:${feed.id}`,
                label: `Remove ${memberName(member)}`,
                color: "red" as const,
                disabled: pending,
                onClick: () =>
                  feeds.keep(
                    feed,
                    (feed.subreddits ?? []).filter((other) => other !== member.name),
                  ),
              },
            ]
          : []),
        {
          id: `remove:${feed.id}`,
          label: "Remove Feed",
          color: "red" as const,
          disabled: pending,
          onClick: () => setRemoving(feed),
        },
      ],
    ],
  });
  const bookmarkList = (kind: Kind, label: string): Action[] => {
    const names = bookmarks.of(kind);
    if (!names.length) return [];
    const saved = member?.kind === kind && names.includes(member.name.toLowerCase());
    return [
      {
        id: `list:${kind}`,
        label,
        icon: kind === "user" ? icons.bookmarkedUser : icons.bookmarkedFeed,
        menu: [
          members(
            kind,
            names.map((each) => ({ kind, name: each })),
          ),
          saved
            ? [
                {
                  id: `drop:${kind}`,
                  label: `Remove ${memberName(member)}`,
                  color: "red" as const,
                  disabled: pending,
                  onClick: () => bookmarks.toggle.mutate({ ...member, saved: true }),
                },
              ]
            : [],
        ],
      },
    ];
  };
  const newFeed: Action = {
    id: "new-feed",
    label: "New Feed…",
    icon: icons.add,
    disabled: feeds.items.length >= maxFeeds,
    onClick: () => setEditing({ subreddits: member?.kind === "subreddit" ? [member.name] : [] }),
  };
  const lists: Action = {
    id: "lists",
    label: "Lists",
    menu: [
      [open("front", "Front Page", "/", redlibPlace(path)?.kind === "front")],
      [
        ...sorted.map(feedList),
        ...bookmarkList("subreddit", "Subreddits"),
        ...bookmarkList("user", "Users"),
      ],
      [newFeed],
    ],
  };
  const where = (
    <OptionsMenu
      action={lists}
      position="bottom-start"
      target={
        <Menu.Target>
          <Button
            variant="subtle"
            color="gray"
            size="compact-sm"
            miw={0}
            rightSection={<ChevronDown size={iconSizes.sm} />}
          >
            <Text fw={500} size="sm" truncate>
              {name}
            </Text>
          </Button>
        </Menu.Target>
      }
    />
  );
  const addTo: Action | undefined = member && {
    id: "add-to-list",
    label: `Add ${memberName(member)} to List`,
    menu: [
      [
        ...(member.kind === "subreddit"
          ? sorted
              .filter((feed) => !feed.user)
              .map((feed) => ({
                id: `add:${feed.id}`,
                label: feed.name,
                checked: holds(feed, member),
                disabled: pending,
                onClick: () =>
                  feeds.keep(
                    feed,
                    holds(feed, member)
                      ? (feed.subreddits ?? []).filter((other) => other !== member.name)
                      : [...(feed.subreddits ?? []), member.name],
                  ),
              }))
          : []),
        {
          id: "add:bookmarks",
          label: member.kind === "user" ? "Users" : "Subreddits",
          checked: bookmarks.of(member.kind).includes(member.name.toLowerCase()),
          disabled: pending,
          onClick: () =>
            bookmarks.toggle.mutate({
              ...member,
              saved: bookmarks.of(member.kind).includes(member.name.toLowerCase()),
            }),
        },
      ],
      member.kind === "subreddit" ? [newFeed] : [],
    ],
  };
  const add = addTo && (
    <OptionsMenu
      action={addTo}
      position="bottom-end"
      target={
        <PopupTooltip label={addTo.label}>
          <Menu.Target>
            {phone ? (
              <ActionIcon variant="subtle" color="gray" aria-label={addTo.label}>
                <icons.bookmarkFeed />
              </ActionIcon>
            ) : (
              <Button
                variant="subtle"
                color="gray"
                size="compact-sm"
                aria-label={addTo.label}
                leftSection={<icons.bookmarkFeed />}
                rightSection={<ChevronDown size={iconSizes.sm} />}
              >
                Add to List
              </Button>
            )}
          </Menu.Target>
        </PopupTooltip>
      }
    />
  );
  const dialogs = (
    <>
      {editing && (
        <RedditFeedDialog
          feed={"id" in editing ? editing : undefined}
          subreddits={editing.subreddits ?? []}
          names={feeds.items.filter((feed) => feed !== editing).map((feed) => feed.name)}
          save={feeds.save}
          onSave={async (feed) => {
            await feeds.put(feed);
            setEditing(undefined);
            if (!("id" in editing)) onOpen(feedPath(feed));
          }}
          onClose={() => setEditing(undefined)}
        />
      )}
      <ConfirmDialog
        opened={Boolean(removing)}
        title="Remove Feed"
        action="Remove"
        pending={feeds.remove.isPending}
        onConfirm={() =>
          removing &&
          feeds.remove.mutate(removing.id, {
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
  return { where, add, dialogs };
}
