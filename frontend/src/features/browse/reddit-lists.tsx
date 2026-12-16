import { BookmarkPlus, Plus } from "lucide";
import { createSignal, Show } from "solid-js";

import type { RedditFeed } from "../../data/plugins/reddit/queries";
import {
  useRedditBookmark,
  useRedditBookmarks,
  useRedditFeeds,
  useSaveFeeds,
} from "../../queries/browse";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { FeedDialog } from "./reddit-feed";
import { feedPlace, memberLabel, memberOf, memberPath, placeLabel, type Member } from "./redlib";

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/**
 * Reddit's lists: the place menu (Front Page, then feeds, subreddits and users, each A–Z) and Add
 * to List. Each feed's submenu opens, edits or deletes it.
 */
export function RedditLists(props: { place: string; onOpen: (place: string) => void }) {
  const feeds = useRedditFeeds(),
    save = useSaveFeeds(),
    bookmarks = useRedditBookmarks(),
    bookmark = useRedditBookmark();
  // The feed being created or edited: the feed itself when editing, and the subreddits it starts with.
  const [editing, setEditing] = createSignal<{ feed?: RedditFeed; subreddits: string[] }>();
  const [deleting, setDeleting] = createSignal<RedditFeed>();
  const member = () => memberOf(props.place);
  const all = () => feeds.data ?? [];
  const saved = (kind: Member["kind"]) =>
    (bookmarks.data ?? [])
      .filter((b) => b.kind === kind)
      .map((b) => ({ kind, name: b.id }) as Member)
      .toSorted(byName);
  const holds = (f: RedditFeed, m: Member) =>
    m.kind === "subreddit" && !!f.subreddits?.includes(m.name);
  const put = (next: RedditFeed[]) =>
    save.mutate(next.filter((f) => f.user || f.subreddits?.length));
  const edit = (f: RedditFeed, subreddits: string[]) =>
    put(all().map((x) => (x.id === f.id ? { ...f, subreddits } : x)));
  const open = (m: Member): MenuItem => ({
    label: memberLabel(m),
    checked: props.place === memberPath(m),
    onSelect: () => props.onOpen(memberPath(m)),
  });
  const group = (label: string, kind: Member["kind"]): MenuItem[] =>
    saved(kind).length
      ? [{ label, divider: true, items: saved(kind).toSorted(byName).map(open) }]
      : [];
  const lists = (): MenuItem[] => [
    { label: "Front Page", checked: props.place === "", onSelect: () => props.onOpen("") },
    ...all()
      .toSorted(byName)
      .map((f, i) => ({
        label: f.name,
        divider: i === 0,
        checked: props.place === feedPlace(f),
        items: [
          { label: "Open Feed", onSelect: () => props.onOpen(feedPlace(f)) },
          ...(f.user
            ? []
            : (f.subreddits ?? []).toSorted().map((s) => open({ kind: "subreddit", name: s }))),
          ...(f.user
            ? []
            : [
                {
                  label: "Edit Feed…",
                  divider: true,
                  onSelect: () => setEditing({ feed: f, subreddits: f.subreddits ?? [] }),
                },
              ]),
          { label: "Delete Feed…", danger: true, onSelect: () => setDeleting(f) },
        ],
      })),
    ...group("Subreddits", "subreddit"),
    ...group("Users", "user"),
    {
      label: "New Feed…",
      icon: <Icon of={Plus} />,
      divider: true,
      onSelect: () => setEditing({ subreddits: [] }),
    },
  ];
  const add = (): MenuItem[] => {
    const m = () => member()!;
    const on = () => saved(m().kind).some((s) => s.name === m().name);
    return [
      ...(m().kind === "subreddit"
        ? all()
            .filter((f) => !f.user)
            .toSorted(byName)
            .map((f) => ({
              label: f.name,
              checked: holds(f, m()),
              keepOpen: true,
              onSelect: () =>
                edit(
                  f,
                  holds(f, m())
                    ? f.subreddits!.filter((s) => s !== m().name)
                    : [...(f.subreddits ?? []), m().name],
                ),
            }))
        : []),
      {
        label: m().kind === "user" ? "Users" : "Subreddits",
        checked: on(),
        keepOpen: true,
        onSelect: () => bookmark.mutate({ kind: m().kind, name: m().name, saved: on() }),
      },
      ...(m().kind === "subreddit"
        ? [
            {
              label: "New Feed…",
              icon: <Icon of={Plus} />,
              divider: true,
              onSelect: () => setEditing({ subreddits: [m().name] }),
            },
          ]
        : []),
    ];
  };
  const store = async (name: string, subreddits: string[]) => {
    const feed = editing()?.feed;
    if (feed) {
      await put(all().map((x) => (x.id === feed.id ? { ...x, name, subreddits } : x)));
      setEditing(undefined);
      return;
    }
    const id =
      name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 64) || "feed";
    const unique = all().some((f) => f.id === id) ? `${id}-${all().length + 1}` : id;
    await save.mutate([...all(), { id: unique, name, subreddits }]);
    setEditing(undefined);
    props.onOpen(`/r/${subreddits.join("+")}`);
  };
  return (
    <>
      <Menu
        label="Lists"
        placement="bottom-start"
        items={lists()}
        trigger={(p) => (
          <Button {...p} variant="ghost" menu aria-label="Lists" class="shrink-0">
            <span class="max-w-40 truncate">
              {all().find((f) => feedPlace(f) === props.place)?.name ?? placeLabel(props.place)}
            </span>
          </Button>
        )}
      />
      <Show when={member()}>
        <Menu
          label="Add to List"
          items={add()}
          trigger={(p) => (
            <Button {...p} variant="ghost" label="Add to List" class="shrink-0">
              <Icon of={BookmarkPlus} />
            </Button>
          )}
        />
      </Show>
      <Show when={editing()}>
        {(e) => (
          <FeedDialog
            feed={e().feed}
            subreddits={e().subreddits}
            busy={save.isPending}
            onSave={(name, subreddits) => void store(name, subreddits)}
            onClose={() => setEditing(undefined)}
          />
        )}
      </Show>
      <Confirm
        open={!!deleting()}
        onOpenChange={(o) => !o && setDeleting(undefined)}
        title="Delete Feed"
        action="Delete"
        danger
        onConfirm={() => put(all().filter((x) => x.id !== deleting()?.id))}
      >
        {`“${deleting()?.name}” leaves your lists.`}
      </Confirm>
    </>
  );
}
