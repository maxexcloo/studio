import {
  Copy,
  ExternalLink,
  House,
  Info,
  ListPlus,
  MessageSquare,
  Pencil,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  UserPlus,
} from "lucide";
import { Show } from "solid-js";

import { desktop } from "../../lib/screen/viewport";
import { Button } from "../../ui/buttons/button";
import { Segmented } from "../../ui/buttons/segmented";
import { askText, confirmAction, taken } from "../../ui/dialogs/dialogs";
import { Popup } from "../../ui/layers/popup";
import { Icon } from "../../ui/marks/icon";
import type { MenuItem } from "../../ui/menus/menu";
import { byLabel, group } from "../../ui/menus/menu-items";
import { copy } from "../../ui/notices/clipboard";
import { undoable } from "../../ui/notices/undo";
import { BrowseSort } from "../browse/sort";
import { type RedditSubredditInfo, useDeleteCollection, useRenameCollection } from "./queries";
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

const SAVED_SORTS: { value: SavedSort; label: string }[][] = [
  [
    { value: "saved", label: "Newest Liked" },
    { value: "savedReverse", label: "Oldest Liked" },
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
 * Sort, named on its button (`Top – This Week`): each ranked sort heads its times, so one press
 * sets both.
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
  const groups = () => {
    const names: Record<string, string> = searching() ? SEARCH_SORTS : SORTS;
    const order = searching()
      ? [["relevance", "hot"], ["top"], ["new", "comments"]]
      : user()
        ? [["hot", "new"], ["top"], ["controversial"]]
        : [["hot", "new"], ["top"], ["rising"], ["controversial"]];
    return order.map((group) => group.map((s) => ({ value: s, label: names[s]! })));
  };
  // A search's other sorts look over all time.
  const save = (sort: string, period: string = searching() ? "all" : prefs.sorts[kind()].period) =>
    savePrefs({ sorts: { ...prefs.sorts, [kind()]: { sort, period } } });
  return (
    <Show
      when={spot().place === SAVED}
      fallback={
        <BrowseSort
          groups={groups()}
          value={value()}
          onChange={(s) => save(s)}
          time={{
            options: Object.entries(PERIODS).map(([value, label]) => ({ value, label })),
            value: prefs.sorts[kind()].period,
            ranks: ranged,
            onChange: save,
          }}
        />
      }
    >
      <BrowseSort groups={SAVED_SORTS} value={props.savedSort} onChange={props.onSavedSort} />
    </Show>
  );
}

/**
 * The place's own actions, inside the places menu: following a subreddit or user and putting it in a
 * feed, editing and renaming a feed or collection, where Reddit opens, leaving for Reddit, then
 * deleting last. Reddit's own places, Liked and a search have none.
 */
function usePlaceActions(getReddit: () => Reddit) {
  const removeList = useDeleteCollection(),
    renameList = useRenameCollection();
  const renameCollection = (list: string) =>
    askText({
      title: "Rename Collection",
      label: "Name",
      action: "Rename",
      initial: list,
      refuse: taken(
        getReddit()
          .collections()
          .map((name) => ({ name })),
        list,
      ),
      run: (name) => {
        void renameList({ from: list, name });
        go({ place: SAVED, list: name });
      },
    });
  const deleteCollection = (list: string) =>
    confirmAction({
      title: "Delete Collection",
      action: "Delete",
      body: `“${list}” is deleted; what is in it stays liked.`,
      danger: true,
      run: () => {
        void removeList.mutate(list);
        go({ place: SAVED });
      },
    });
  const deleteFeed = (id: string, name: string) => {
    const reddit = getReddit();
    const gone = reddit.feeds().filter((x) => x.id === id);
    void reddit.saveFeeds(reddit.feeds().filter((x) => x.id !== id));
    open("");
    undoable(`Deleted ${name}`, () => void reddit.saveFeeds([...reddit.feeds(), ...gone]));
  };
  function items(): { top: MenuItem[]; danger: MenuItem[] } {
    const reddit = getReddit();
    const place = spot().place;
    if (place === SAVED) {
      const list = reddit.collections().includes(spot().list) ? spot().list : "";
      return list
        ? {
            top: [
              {
                label: "Rename Collection…",
                icon: <Icon of={Pencil} />,
                onSelect: () => renameCollection(list),
              },
            ],
            danger: [
              {
                label: "Delete Collection",
                icon: <Icon of={Trash2} />,
                danger: true,
                onSelect: () => deleteCollection(list),
              },
            ],
          }
        : { top: [], danger: [] };
    }
    if (spot().q || place in HOME) return { top: [], danger: [] };
    const placeLower = place.toLowerCase();
    const m = memberOf(place);
    const feed = reddit.feeds().find((f) => feedPlace(f).toLowerCase() === placeLower);
    const knownPlace = reddit.places().some((f) => feedPlace(f).toLowerCase() === placeLower);
    // A feed of its own subreddits, as a user's feed is Reddit's.
    const own = feed && !feed.user ? feed : undefined;
    const multi = !feed && !knownPlace && place.startsWith("/r/") && place.includes("+");
    if (!m && !feed && !multi) return { top: [], danger: [] };
    return {
      top: [
        // Follow has a section of its own, so it stays put as it becomes Unfollow.
        ...(m
          ? [
              {
                label: reddit.follows(m) ? "Unfollow" : "Follow",
                icon: <Icon of={reddit.follows(m) ? UserCheck : UserPlus} />,
                onSelect: () => reddit.follow(m),
              },
            ]
          : []),
        ...group(
          byLabel([
            ...(m
              ? [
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
          ]),
        ),
        ...group(
          byLabel([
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
              label: "Open First",
              description: "Reddit opens here.",
              icon: <Icon of={House} />,
              checked: prefs.home === place,
              onSelect: () => savePrefs({ home: prefs.home === place ? "" : place }),
            },
            {
              label: "Open on Reddit",
              icon: <Icon of={ExternalLink} />,
              onSelect: () =>
                void window.open(
                  redditUrl(reddit.redlib(), path()),
                  "_blank",
                  "noopener,noreferrer",
                ),
            },
          ]),
        ),
      ],
      danger: feed
        ? [
            {
              label: "Delete Feed",
              icon: <Icon of={Trash2} />,
              danger: true,
              onSelect: () => deleteFeed(feed.id, feed.name),
            },
          ]
        : [],
    };
  }
  return items;
}

/** Where Reddit is: the places menu with its actions beside it, plus search scope when searching inside a place. */
export function Where(props: { reddit: Reddit; about?: RedditSubredditInfo; count?: number }) {
  const actions = usePlaceActions(() => props.reddit);
  const searchingInPlace = () =>
    Boolean(spot().q && spot().place !== SAVED && searchable(spot().place));
  return (
    <div class="flex min-w-0 items-center gap-1">
      <Show when={desktop() || !searchingInPlace()}>
        <PlacesMenu
          reddit={props.reddit}
          about={props.about}
          count={props.count}
          actions={actions}
        />
      </Show>
      <Show
        when={
          spot().place !== SAVED && !(spot().place in HOME) && !spot().q && props.about?.description
        }
      >
        {(description) => (
          <Popup
            title={placeLabel(spot().place, props.reddit.places())}
            placement="bottom-start"
            trigger={(p) => (
              <Button {...p} variant="ghost" size="sm" label="About" class="shrink-0">
                <Icon of={Info} />
              </Button>
            )}
          >
            {() => (
              <p class="break-words whitespace-pre-wrap text-sm leading-relaxed text-muted select-text">
                {description()}
              </p>
            )}
          </Popup>
        )}
      </Show>
      <Show when={searchingInPlace()}>
        <Segmented
          label="Search In"
          class="min-w-0 shrink"
          value={listing().everywhere ? "all" : "here"}
          onChange={(v) => go({ q: spot().q, everywhere: v === "all" })}
          options={[
            {
              value: "here",
              label: (
                <span class="block max-w-14 truncate md:max-w-48">
                  {placeLabel(spot().place, props.reddit.places())}
                </span>
              ),
            },
            { value: "all", label: desktop() ? "All of Reddit" : "All", title: "All of Reddit" },
          ]}
        />
      </Show>
    </div>
  );
}
