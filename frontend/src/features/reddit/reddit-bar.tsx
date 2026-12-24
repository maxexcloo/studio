import {
  Copy,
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
import { useDeleteCollection, useRenameCollection } from "../../queries/reddit";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { askText, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem, MoreButton } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { Segmented } from "../../ui/segmented";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { BackButton } from "../browse/back-button";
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
    { value: "savedReverse", label: "Oldest Saved" },
  ],
  [
    { value: "new", label: "Newest Posted" },
    { value: "newReverse", label: "Oldest Posted" },
  ],
  [
    { value: "top", label: "Highest Score" },
    { value: "topReverse", label: "Lowest Score" },
  ],
  [
    { value: "title", label: "Title A–Z" },
    { value: "titleReverse", label: "Title Z–A" },
  ],
];
export type SavedSort =
  | "saved"
  | "savedReverse"
  | "new"
  | "newReverse"
  | "top"
  | "topReverse"
  | "title"
  | "titleReverse";

type Sorting = { savedSort: SavedSort; onSavedSort: (sort: SavedSort) => void };
/**
 * Sort: pairs of the most alike, the usual pair first, then while a sort ranks a stretch of time, a
 * Time section in the same menu; picking a time keeps the sort. The button names the whole choice
 * (`Top · Week`).
 */
export function SortControls(props: Sorting) {
  const searching = () => !!spot().q && spot().place !== SAVED;
  const kind = () => (searching() ? "search" : placeKind(spot().place));
  const user = () => kind() === "user";
  const ranged = (s: string) => (searching() ? s === "top" : timed(s as Sort));
  // A user's posts have no Rising, so they load Hot instead.
  const value = () => {
    const chosen = prefs.sorts[kind()].sort;
    return user() && chosen === "rising" ? "hot" : chosen;
  };
  const groups = (): SortChoice<string>[][] => {
    const names: Record<string, string> = searching() ? SEARCH_SORTS : SORTS;
    const pairs = searching()
      ? [["relevance", "hot"], ["top", "comments"], ["new"]]
      : user()
        ? [
            ["new", "hot"],
            ["top", "controversial"],
          ]
        : [["hot", "rising"], ["new"], ["top", "controversial"]];
    return pairs.map((pair) => pair.map((s) => ({ value: s, label: names[s]! })));
  };
  const save = (sort: string, period: string) =>
    savePrefs({ sorts: { ...prefs.sorts, [kind()]: { sort, period } } });
  // A search's other sorts look over all time.
  const pick = (sort: string) =>
    save(sort, searching() && !ranged(sort) ? "all" : prefs.sorts[kind()].period);
  const time = () =>
    ranged(value())
      ? {
          // Week, Month, All: the period's own name.
          options: Object.entries(PERIODS).map(([p, label]) => ({
            value: p,
            label,
            short: p[0]!.toUpperCase() + p.slice(1),
          })),
          value: prefs.sorts[kind()].period,
          onChange: (p: string) => save(value(), p),
        }
      : undefined;
  return (
    <Show
      when={spot().place === SAVED}
      fallback={<SortMenu groups={groups()} value={value()} onChange={pick} time={time()} named />}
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

/** Follows the subreddit or user on screen, which lists it among the account's places. */
export function Follow(props: { reddit: Reddit }) {
  return (
    <Show when={!spot().q && memberOf(spot().place)}>
      {(m) => (
        <Button
          variant="ghost"
          label={props.reddit.follows(m()) ? "Following" : "Follow"}
          aria-pressed={props.reddit.follows(m()) ? "true" : "false"}
          onClick={() => props.reddit.follow(m())}
        >
          <Icon of={Star} class={{ "fill-current": props.reddit.follows(m()) }} />
        </Button>
      )}
    </Show>
  );
}

/** Puts the subreddit on screen in a feed. */
function PlaceActions(props: { reddit: Reddit }) {
  return (
    <Show when={memberOf(spot().place)?.kind === "subreddit" && memberOf(spot().place)}>
      {(m) => (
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
  const named = () => placeLabel(here(), props.reddit.places());
  const title = () => (spot().q && (spot().everywhere || !here()) ? "All of Reddit" : named());
  const more = (): MenuItem[] => {
    const m = memberOf(here());
    return [
      // Settings first, then what it adds to, then leaving for Reddit.
      ...group([
        {
          label: "Open First",
          description: "Reddit opens here.",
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
      <BackButton steps={trail().length} onBack={back} />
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
          <Menu label="More" items={more()} trigger={(p) => <MoreButton {...p} />} />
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
