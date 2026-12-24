import {
  Copy,
  ExternalLink,
  House,
  ListPlus,
  Pencil,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  UserPlus,
  MessageSquare,
} from "lucide";
import { Show } from "solid-js";

import type { RedditSubredditInfo } from "../../data/plugins/reddit/queries";
import { copy } from "../../lib/clipboard";
import { useDeleteCollection, useRenameCollection } from "../../queries/reddit";
import { askText, confirmAction, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { setAsking, type Reddit } from "./reddit-actions";
import { showComments } from "./reddit-comments";
import { PlacesMenu } from "./reddit-places";
import { go, listing, open, path, prefs, savePrefs, spot } from "./reddit-state";
import {
  feedPlace,
  HOME,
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
 * Time section in the same menu; picking a time keeps the sort.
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
          options: Object.entries(PERIODS).map(([p, label]) => ({
            value: p,
            label,
          })),
          value: prefs.sorts[kind()].period,
          onChange: (p: string) => save(value(), p),
        }
      : undefined;
  return (
    <Show
      when={spot().place === SAVED}
      fallback={<SortMenu groups={groups()} value={value()} onChange={pick} time={time()} />}
    >
      <SortMenu
        groups={SAVED_SORTS}
        value={props.savedSort}
        onChange={props.onSavedSort}
        fallback="saved"
      />
    </Show>
  );
}

/**
 * The place's own actions, by the place dropdown: following a subreddit or user and putting it in a
 * feed, editing and renaming a feed or collection, where Reddit opens, leaving for Reddit, then
 * deleting. Reddit's own places, Saved and a search have none.
 */
export function usePlaceActions(reddit: Reddit) {
  const removeList = useDeleteCollection(),
    renameList = useRenameCollection();
  const renameCollection = (list: string) =>
    askText({
      title: "Rename Collection",
      label: "Name",
      action: "Rename",
      initial: list,
      refuse: taken(
        reddit.collections().map((name) => ({ name })),
        list,
      ),
      run: (name) => {
        void renameList.mutate({ from: list, name });
        go({ place: SAVED, list: name });
      },
    });
  const deleteCollection = (list: string) =>
    confirmAction({
      title: "Delete Collection",
      action: "Delete",
      body: `Posts saved only in “${list}” are removed from Saved.`,
      danger: true,
      run: () => {
        void removeList.mutate(list);
        go({ place: SAVED });
      },
    });
  const deleteFeed = (id: string, name: string) =>
    confirmAction({
      title: "Delete Feed",
      action: "Delete",
      body: `“${name}” is removed from your feeds.`,
      danger: true,
      run: () => {
        void reddit.saveFeeds(reddit.feeds().filter((x) => x.id !== id));
        open("");
      },
    });
  function items(): MenuItem[] {
    const place = spot().place;
    if (place === SAVED) {
      const list = reddit.collections().includes(spot().list) ? spot().list : "";
      return list
        ? [
            {
              label: "Rename Collection…",
              icon: <Icon of={Pencil} />,
              onSelect: () => renameCollection(list),
            },
            {
              label: "Delete Collection",
              icon: <Icon of={Trash2} />,
              danger: true,
              divider: true,
              onSelect: () => deleteCollection(list),
            },
          ]
        : [];
    }
    if (spot().q || place in HOME) return [];
    const m = memberOf(place);
    const feed = reddit.feeds().find((f) => feedPlace(f) === place);
    // A feed of its own subreddits, as a user's feed is Reddit's.
    const own = feed && !feed.user ? feed : undefined;
    const multi = !feed && place.startsWith("/r/") && place.includes("+");
    if (!m && !feed && !multi) return [];
    return [
      ...(m
        ? [
            {
              label: reddit.follows(m) ? "Unfollow" : "Follow",
              icon: <Icon of={reddit.follows(m) ? UserCheck : UserPlus} />,
              onSelect: () => reddit.follow(m),
            },
            ...(m.kind === "user"
              ? [
                  {
                    label: "Comments",
                    icon: <Icon of={MessageSquare} />,
                    onSelect: () => showComments(m.name),
                  },
                ]
              : []),
            ...(m.kind === "subreddit"
              ? [
                  {
                    label: "Add to Feed",
                    icon: <Icon of={ListPlus} />,
                    items: reddit.feedItems(m.name),
                  },
                ]
              : []),
          ]
        : []),
      ...(own
        ? [
            {
              label: "Edit Feed…",
              icon: <Icon of={SlidersHorizontal} />,
              onSelect: () =>
                setAsking({
                  feed: { id: own.id, name: own.name, subreddits: own.subreddits ?? [] },
                }),
            },
            {
              label: "Rename Feed…",
              icon: <Icon of={Pencil} />,
              onSelect: () => reddit.renameFeed(own),
            },
          ]
        : []),
      ...(multi
        ? [
            {
              label: "Save as Feed…",
              icon: <Icon of={ListPlus} />,
              onSelect: () => setAsking({ feed: { subreddits: place.slice(3).split("+") } }),
            },
          ]
        : []),
      {
        label: "Open First",
        description: "Reddit opens here.",
        icon: <Icon of={House} />,
        checked: prefs.home === place,
        divider: true,
        onSelect: () => savePrefs({ home: prefs.home === place ? "" : place }),
      },
      ...(own
        ? [
            {
              label: "Copy as Multireddit",
              icon: <Icon of={Copy} />,
              onSelect: () => void copy((own.subreddits ?? []).join("+")),
            },
          ]
        : []),
      {
        label: "Open on Reddit",
        icon: <Icon of={ExternalLink} />,
        onSelect: () =>
          void window.open(redditUrl(reddit.redlib(), path()), "_blank", "noopener,noreferrer"),
      },
      ...(feed
        ? [
            {
              label: "Delete Feed",
              icon: <Icon of={Trash2} />,
              danger: true,
              divider: true,
              onSelect: () => deleteFeed(feed.id, feed.name),
            },
          ]
        : []),
    ];
  }
  return items;
}

/** Where Reddit is: a search in a place chooses how widely it looks, else the menu of places. */
export function Where(props: { reddit: Reddit; about?: RedditSubredditInfo; count?: number }) {
  return (
    <Show
      when={spot().q && spot().place !== SAVED && searchable(spot().place)}
      fallback={<PlacesMenu reddit={props.reddit} about={props.about} count={props.count} />}
    >
      <Segmented
        label="Search In"
        value={listing().everywhere ? "all" : "here"}
        onChange={(v) => go({ q: spot().q, everywhere: v === "all" })}
        options={[
          {
            value: "here",
            label: (
              <span class="block max-w-24 truncate md:max-w-48">
                {placeLabel(spot().place, props.reddit.places())}
              </span>
            ),
          },
          { value: "all", label: "All of Reddit" },
        ]}
      />
    </Show>
  );
}
