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
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Modal } from "../../ui/modal";
import { TextField } from "../../ui/text-field";
import { feedPlace, memberLabel, memberOf, memberPath, placeLabel, type Member } from "./redlib";

const names = (text: string) => [
  ...new Set(
    text
      .split(/[\s,+]+/)
      .map((s) => s.replace(/^\/?r\//i, "").toLowerCase())
      .filter((s) => /^[a-z0-9_]{2,21}$/.test(s)),
  ),
];

/** Reddit's lists: the place menu (Front Page, feeds, saved subreddits and users) and Add to List. */
export function RedditLists(props: { place: string; onOpen: (place: string) => void }) {
  const feeds = useRedditFeeds(),
    save = useSaveFeeds(),
    bookmarks = useRedditBookmarks(),
    bookmark = useRedditBookmark();
  const [creating, setCreating] = createSignal(false);
  const [editing, setEditing] = createSignal<RedditFeed>();
  const [name, setName] = createSignal("");
  const [text, setText] = createSignal("");
  const member = () => memberOf(props.place);
  const all = () => feeds.data ?? [];
  const saved = (kind: Member["kind"]) =>
    (bookmarks.data ?? [])
      .filter((b) => b.kind === kind)
      .map((b) => ({ kind, name: b.id }) as Member);
  const holds = (f: RedditFeed, m: Member) =>
    m.kind === "subreddit" && !!f.subreddits?.includes(m.name);
  const put = (next: RedditFeed[]) =>
    save.mutate(next.filter((f) => f.user || f.subreddits?.length));
  const edit = (f: RedditFeed, subreddits: string[]) =>
    put(all().map((x) => (x.id === f.id ? { ...f, subreddits } : x)));
  const form = (f?: RedditFeed, subreddits = f?.subreddits ?? []) => {
    setEditing(f);
    setName(f?.name ?? "");
    setText(subreddits.join(", "));
    setCreating(true);
  };
  const open = (m: Member): MenuItem => ({
    label: memberLabel(m),
    checked: props.place === memberPath(m),
    onSelect: () => props.onOpen(memberPath(m)),
  });
  const az = <T extends { name: string }>(list: T[]) =>
    [...list].sort((x, y) => x.name.localeCompare(y.name));
  const group = (label: string, kind: Member["kind"]): MenuItem[] =>
    saved(kind).length ? [{ label, items: az(saved(kind)).map(open) }] : [];
  const feedItems = (f: RedditFeed): MenuItem[] => [
    { label: "Open Feed", onSelect: () => props.onOpen(feedPlace(f)) },
    ...(f.user
      ? []
      : [...(f.subreddits ?? [])].sort().map((s) => open({ kind: "subreddit", name: s }))),
    ...(f.user ? [] : [{ label: "Edit Feed…", divider: true, onSelect: () => form(f) }]),
    {
      label: "Remove Feed",
      danger: true,
      divider: true,
      onSelect: () => put(all().filter((x) => x.id !== f.id)),
    },
  ];
  const lists = (): MenuItem[] => [
    { label: "Front Page", checked: props.place === "", onSelect: () => props.onOpen("") },
    ...az(all()).map((f) => ({ label: f.name, items: feedItems(f) })),
    ...group("Subreddits", "subreddit"),
    ...group("Users", "user"),
    {
      label: "New Feed…",
      icon: <Icon of={Plus} />,
      divider: true,
      onSelect: () => form(),
    },
  ];
  const add = (): MenuItem[] => {
    const m = () => member()!;
    const on = () => saved(m().kind).some((s) => s.name === m().name);
    return [
      ...(m().kind === "subreddit"
        ? az(all().filter((f) => !f.user)).map((f) => ({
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
              onSelect: () => form(undefined, [m().name]),
            },
          ]
        : []),
    ];
  };
  const create = async () => {
    const subreddits = names(text());
    const feed = editing();
    if (feed) {
      if (!name().trim() || !subreddits.length) return;
      await save.mutate(
        all().map((x) => (x.id === feed.id ? { ...x, name: name().trim(), subreddits } : x)),
      );
      setCreating(false);
      return;
    }
    const id = name()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64);
    if (!name().trim() || !id || !subreddits.length) return;
    const unique = all().some((f) => f.id === id) ? `${id}-${all().length + 1}` : id;
    await save.mutate([...all(), { id: unique, name: name().trim(), subreddits }]);
    setCreating(false);
    props.onOpen(`/r/${subreddits.join("+")}`);
    setName("");
    setText("");
  };
  return (
    <>
      <Menu
        label="Lists"
        placement="bottom-start"
        items={lists()}
        trigger={(p) => (
          <Button {...p} variant="tertiary" menu aria-label="Lists">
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
            <Button {...p} variant="tertiary" label="Add to List">
              <Icon of={BookmarkPlus} />
            </Button>
          )}
        />
      </Show>
      <Modal
        open={creating()}
        onOpenChange={setCreating}
        title={editing() ? "Edit Feed" : "New Feed"}
      >
        <form
          class="flex flex-col gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <TextField label="Name" value={name()} onChange={setName} autofocus />
          <TextField
            label="Subreddits"
            value={text()}
            onChange={setText}
            placeholder="pics, earthporn"
          />
          <Button type="submit" disabled={save.isPending}>
            Save
          </Button>
        </form>
      </Modal>
    </>
  );
}
