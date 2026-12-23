import {
  ArrowLeft,
  Copy,
  Ellipsis,
  ExternalLink,
  House,
  ListPlus,
  Pencil,
  SlidersHorizontal,
  Star,
  Trash2,
} from "lucide";
import { createSignal, Show } from "solid-js";

import type { RedditFeed, RedditSubredditInfo } from "../../data/plugins/reddit/queries";
import { copy } from "../../lib/clipboard";
import { desktop } from "../../lib/viewport";
import { useDeleteCollection, useRenameCollection } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { askText, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { Segmented } from "../../ui/segmented";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { SAVED_LIST, setAsking, type Reddit } from "./reddit-actions";
import { PlacesMenu } from "./reddit-places";
import { back, go, listing, open, path, prefs, savePrefs, spot, trail } from "./reddit-state";
import {
  feedPlace,
  memberOf,
  PERIODS,
  placeKind,
  placeLabel,
  redditUrl,
  SAVED,
  SEARCH_SORTS,
  searchable,
  SORTS,
  timed,
  type Sort,
} from "./redlib";

const SAVED_SORTS: SortChoice<SavedSort>[][] = [
  [
    { value: "saved", label: "Newest Saved" },
    { value: "new", label: "Newest" },
  ],
  [
    { value: "title", label: "Title A–Z" },
    { value: "titleReverse", label: "Title Z–A" },
  ],
  [{ value: "top", label: "Top" }],
];
export type SavedSort = "saved" | "new" | "title" | "titleReverse" | "top";

/** The sort each kind of place opens with. */
const USUAL = { front: "hot", search: "relevance", subreddit: "hot", user: "new" } as const;

type Sorting = { savedSort: SavedSort; onSavedSort: (sort: SavedSort) => void };
/**
 * Sort, as the gallery's: the plain sorts, then each ranked sort's time ranges as choices of their
 * own (`Top · This Week`), so any listing is one pick away.
 */
export function SortControls(props: Sorting) {
  const searching = () => !!spot().q && spot().place !== SAVED;
  const kind = () => (searching() ? "search" : placeKind(spot().place));
  const user = () => kind() === "user";
  const ranged = (s: string) => (searching() ? s === "top" : timed(s as Sort));
  // A user's posts have no Rising, so they load Hot instead.
  const value = () => {
    const { sort: chosen, period } = prefs.sorts[kind()];
    const sort = user() && chosen === "rising" ? "hot" : chosen;
    return ranged(sort) ? `${sort}:${period}` : sort;
  };
  const groups = (): SortChoice<string>[][] => {
    const names: Record<string, string> = searching() ? SEARCH_SORTS : SORTS;
    const plain = searching()
      ? ["comments", "hot", "new", "relevance"]
      : ["hot", "new", "rising"].filter((s) => !user() || s !== "rising");
    return [
      plain.map((s) => ({ value: s, label: names[s]! })),
      ...(searching() ? ["top"] : ["top", "controversial"]).map((s) =>
        Object.entries(PERIODS).map(([p, name]) => ({
          value: `${s}:${p}`,
          label: `${names[s]} · ${name}`,
          name: names[s],
        })),
      ),
    ];
  };
  const pick = (chosen: string) => {
    // A search's other sorts look over all time.
    const [sort, period = searching() ? "all" : prefs.sorts[kind()].period] = chosen.split(":");
    savePrefs({ sorts: { ...prefs.sorts, [kind()]: { sort, period } } });
  };
  return (
    <Show
      when={spot().place === SAVED}
      fallback={
        <SortMenu
          groups={groups()}
          value={value()}
          onChange={pick}
          fallback={USUAL[kind()]}
          named
        />
      }
    >
      <SortMenu
        groups={SAVED_SORTS}
        value={props.savedSort}
        onChange={props.onSavedSort}
        fallback="saved"
        named
      />
    </Show>
  );
}

/** Keeps the subreddit or user on screen among the account's places, or puts the subreddit in a feed. */
function PlaceActions(props: { reddit: Reddit }) {
  return (
    <Show when={memberOf(spot().place)}>
      {(m) => (
        <>
          <Button
            variant="ghost"
            label={props.reddit.follows(m()) ? "In Your Places" : "Add to Your Places"}
            aria-pressed={props.reddit.follows(m()) ? "true" : "false"}
            class="shrink-0"
            onClick={() => props.reddit.follow(m())}
          >
            <Icon of={Star} class={{ "fill-current": props.reddit.follows(m()) }} />
          </Button>
          <Show when={m().kind === "subreddit"}>
            <Menu
              label="Add to Feed"
              placement="bottom-start"
              items={props.reddit.feedItems(m().name)}
              trigger={(p) => (
                <Button {...p} variant="ghost" label="Add to Feed" class="shrink-0">
                  <Icon of={ListPlus} />
                </Button>
              )}
            />
          </Show>
        </>
      )}
    </Show>
  );
}

/** The saved posts shown, by collection, and renaming or deleting the one chosen. */
function CollectionMenu(props: {
  reddit: Reddit;
  collection: string;
  onCollection: (name: string) => void;
}) {
  const [deleting, setDeleting] = createSignal<string>();
  const remove = useDeleteCollection();
  const rename = useRenameCollection();
  const count = (c: string) =>
    c
      ? [...props.reddit.saved().values()].filter((s) => s.lists.includes(c)).length
      : props.reddit.saved().size;
  const items = (): MenuItem[] => [
    ...["", ...props.reddit.collections()].map((c) => ({
      label: c || "All Saved",
      checked: c === props.collection,
      onSelect: () => props.onCollection(c),
    })),
    ...(props.collection && props.collection !== SAVED_LIST
      ? [
          {
            label: "Rename Collection…",
            divider: true,
            onSelect: () => {
              const from = props.collection;
              askText({
                title: "Rename Collection",
                label: "Name",
                action: "Rename",
                initial: from,
                refuse: taken(
                  props.reddit.collections().map((name) => ({ name })),
                  from,
                ),
                run: (name) => void rename.mutate({ from, name }),
              });
            },
          },
          {
            label: "Delete Collection",
            danger: true,
            divider: true,
            onSelect: () => setDeleting(props.collection),
          },
        ]
      : []),
  ];
  return (
    <>
      <Menu
        label="Collection"
        placement="bottom-start"
        items={items()}
        trigger={(p) => (
          <Button
            {...p}
            variant="ghost"
            menu
            aria-label="Collection"
            class="min-w-11 shrink gap-1.5 px-2! md:shrink-0"
          >
            <span class="min-w-0 truncate md:max-w-56">{props.collection || "All Saved"}</span>
            <span class="font-normal text-muted tabular-nums max-md:hidden">
              {count(props.collection)}
            </span>
          </Button>
        )}
      />
      <Confirm
        open={!!deleting()}
        onOpenChange={(o) => !o && setDeleting(undefined)}
        title="Delete Collection"
        action="Delete"
        danger
        onConfirm={() => {
          void remove.mutate(deleting()!);
          props.onCollection("");
        }}
      >
        {`Posts saved only in “${deleting()}” are removed from Saved.`}
      </Confirm>
    </>
  );
}

/** Where Reddit is and what can be done with that place; a search there chooses how widely it looks. */
export function Strip(props: {
  reddit: Reddit;
  about?: RedditSubredditInfo;
  collection: string;
  onCollection: (name: string) => void;
}) {
  const [deleting, setDeleting] = createSignal<RedditFeed>();
  const feed = () => props.reddit.feeds().find((f) => feedPlace(f) === spot().place);
  const here = () => spot().place;
  const named = () => placeLabel(here(), props.reddit.feeds());
  const title = () => (spot().q && (spot().everywhere || !here()) ? "All of Reddit" : named());
  const more = (): MenuItem[] => {
    const m = memberOf(here());
    return [
      // Settings first, then what it adds to, then leaving for Reddit.
      ...group([
        ...(!desktop() && m
          ? [
              {
                label: "In Your Places",
                icon: <Icon of={Star} />,
                checked: props.reddit.follows(m),
                onSelect: () => props.reddit.follow(m),
              },
            ]
          : []),
        {
          label: "Open First",
          icon: <Icon of={House} />,
          checked: prefs.home === here(),
          onSelect: () => savePrefs({ home: prefs.home === here() ? "" : here() }),
        },
      ]),
      ...group([
        // Desktop has room for this beside the title.
        ...(!desktop() && m?.kind === "subreddit"
          ? [
              {
                label: "Add to Feed",
                icon: <Icon of={ListPlus} />,
                items: props.reddit.feedItems(m.name),
              },
            ]
          : []),
        ...(feed() && !feed()!.user
          ? [
              {
                label: "Edit Feed…",
                icon: <Icon of={SlidersHorizontal} />,
                onSelect: () =>
                  setAsking({
                    feed: {
                      id: feed()!.id,
                      name: feed()!.name,
                      subreddits: feed()!.subreddits ?? [],
                    },
                  }),
              },
              {
                label: "Rename Feed…",
                icon: <Icon of={Pencil} />,
                onSelect: () => props.reddit.renameFeed(feed()!),
              },
            ]
          : []),
        ...(!feed() && here().includes("+")
          ? [
              {
                label: "Save as Feed…",
                icon: <Icon of={ListPlus} />,
                onSelect: () => setAsking({ feed: { subreddits: here().slice(3).split("+") } }),
              },
            ]
          : []),
      ]),
      ...group([
        ...(feed() && !feed()!.user
          ? [
              {
                label: "Copy as Multireddit",
                icon: <Icon of={Copy} />,
                onSelect: () => void copy((feed()!.subreddits ?? []).join("+")),
              },
            ]
          : []),
        {
          label: "Open on Reddit",
          icon: <Icon of={ExternalLink} />,
          onSelect: () =>
            void window.open(
              redditUrl(props.reddit.redlib(), path()),
              "_blank",
              "noopener,noreferrer",
            ),
        },
      ]),
      ...(feed()
        ? [
            {
              label: "Delete Feed",
              icon: <Icon of={Trash2} />,
              danger: true,
              divider: true,
              onSelect: () => setDeleting(feed()),
            },
          ]
        : []),
    ];
  };
  return (
    <>
      <Show when={trail().length}>
        <Button variant="ghost" label="Back" class="shrink-0" onClick={back}>
          <Icon of={ArrowLeft} />
        </Button>
      </Show>
      <Show
        when={here() !== SAVED}
        fallback={
          <>
            <PlacesMenu reddit={props.reddit} title="Saved" />
            <CollectionMenu
              reddit={props.reddit}
              collection={props.collection}
              onCollection={props.onCollection}
            />
          </>
        }
      >
        <Show
          when={spot().q && searchable(here())}
          fallback={<PlacesMenu reddit={props.reddit} title={title()} about={props.about} />}
        >
          <Segmented
            label="Search In"
            value={listing().everywhere ? "all" : "here"}
            onChange={(v) => go({ q: spot().q, everywhere: v === "all" })}
            options={[
              {
                value: "here",
                label: <span class="block max-w-24 truncate md:max-w-48">{named()}</span>,
              },
              { value: "all", label: "All of Reddit" },
            ]}
          />
        </Show>
        <div class="flex shrink-0 items-center gap-1 max-md:ml-auto">
          <Show when={desktop()}>
            <PlaceActions reddit={props.reddit} />
          </Show>
          <Menu
            label="More"
            items={more()}
            trigger={(p) => (
              <Button {...p} variant="ghost" label="More">
                <Icon of={Ellipsis} />
              </Button>
            )}
          />
        </div>
      </Show>
      <Confirm
        open={!!deleting()}
        onOpenChange={(o) => !o && setDeleting(undefined)}
        title="Delete Feed"
        action="Delete"
        danger
        onConfirm={() => {
          void props.reddit.saveFeeds(props.reddit.feeds().filter((f) => f.id !== deleting()?.id));
          open("");
        }}
      >
        {`“${deleting()?.name}” is removed from your feeds.`}
      </Confirm>
    </>
  );
}
