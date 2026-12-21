import { ArrowLeft, Ellipsis, ExternalLink, House, ListPlus, Compass, Pencil, Star } from "lucide";
import { createSignal, Show } from "solid-js";

import type { RedditSubredditInfo } from "../../data/plugins/reddit/queries";
import { desktop } from "../../lib/viewport";
import { useDeleteCollection, useRenameCollection } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { defaultRow, group } from "../../ui/menu-items";
import { Popup } from "../../ui/popup";
import { Segmented } from "../../ui/segmented";
import { SortButton } from "./frame";
import { SAVED_LIST, setAsking, type Reddit } from "./reddit-actions";
import { compact } from "./reddit-cards";
import { Places } from "./reddit-places";
import { back, go, listing, path, prefs, savePrefs, spot, trail } from "./reddit-state";
import { ViewPopup } from "./reddit-view";
import {
  feedPlace,
  memberOf,
  PERIODS,
  placeLabel,
  redditUrl,
  SAVED,
  SEARCH_SORTS,
  searchable,
  SORTS,
  timed,
  type Period,
  type SearchSort,
  type Sort,
} from "./redlib";

const choices = <T extends string>(of: Record<T, string>) =>
  (Object.entries(of) as [T, string][]).map(([value, label]) => ({ value, label }));
/** Sorts in their groups, each after the first starting with a divider, as in a sort menu. */
const grouped = <T extends string>(of: Record<T, string>, groups: T[][]) =>
  groups.flatMap((g, gi) =>
    g.map((value, i) => ({ value, label: of[value], divider: gi > 0 && i === 0 })),
  );

export const SAVED_SORTS = {
  saved: "Last Saved",
  new: "Newest",
  title: "Title A–Z",
  titleReverse: "Title Z–A",
  top: "Top",
} as const;
export type SavedSort = keyof typeof SAVED_SORTS;

type Sorting = { savedSort: SavedSort; onSavedSort: (sort: SavedSort) => void };
/** Sort and, where it ranks one, the time range: sorts in view where there is room, else one menu. */
function SortControls(props: Sorting) {
  const searching = () => !!spot().q && spot().place !== SAVED;
  const user = () => memberOf(spot().place)?.kind === "user";
  const sorts = () =>
    searching()
      ? grouped(SEARCH_SORTS, [["relevance", "hot"], ["new"], ["top", "comments"]])
      : grouped(SORTS, [["hot", "rising"], ["new"], ["top", "controversial"]]).filter(
          (s) => !user() || s.value !== "rising",
        );
  // A user's posts have no Rising, so they load Hot instead.
  const sort = () =>
    searching() ? prefs.searchSort : user() && prefs.sort === "rising" ? "hot" : prefs.sort;
  const setSort = (v: string) =>
    savePrefs(searching() ? { searchSort: v as SearchSort } : { sort: v as Sort });
  const period = () => (searching() ? prefs.searchPeriod : prefs.period);
  const setPeriod = (v: Period) => savePrefs(searching() ? { searchPeriod: v } : { period: v });
  const ranged = () => searching() || timed(prefs.sort);
  const periods = (): MenuItem[] =>
    choices(PERIODS).map((p) => ({
      label: p.label,
      checked: p.value === period(),
      onSelect: () => setPeriod(p.value),
    }));
  const standard = () =>
    searching() ? { sort: "relevance", period: "all" } : { sort: "hot", period: "week" };
  const menu = (): MenuItem[] => [
    defaultRow(sort() !== standard().sort || (ranged() && period() !== standard().period), () => {
      setSort(standard().sort);
      setPeriod(standard().period as Period);
    }),
    ...sorts().map((s, i) => ({
      label: s.label,
      section: i === 0 ? "Sort" : undefined,
      divider: s.divider,
      checked: s.value === sort(),
      // Its time range follows in the same menu.
      keepOpen: searching() || timed(s.value as Sort),
      onSelect: () => setSort(s.value),
    })),
    ...(ranged() ? periods().map((p, i) => ({ ...p, section: i === 0 ? "Time" : undefined })) : []),
  ];
  const unsort = () => props.onSavedSort("saved");
  const saves = (): MenuItem[] => [
    defaultRow(props.savedSort !== "saved", unsort),
    ...group(
      grouped(SAVED_SORTS, [["saved", "new"], ["title", "titleReverse"], ["top"]]).map((s) => ({
        label: s.label,
        divider: s.divider,
        checked: s.value === props.savedSort,
        onSelect: () => props.onSavedSort(s.value),
      })),
    ),
  ];
  const onSaved = () => spot().place === SAVED;
  const button = (label: string, name: string, items: MenuItem[]) => (
    <Menu
      label={name}
      items={items}
      trigger={(p) => (
        <Button {...p} variant="ghost" menu aria-label={`${name}: ${label}`} class="shrink-0 px-2">
          {label}
        </Button>
      )}
    />
  );
  return (
    <Show when={desktop()} fallback={<SortButton items={onSaved() ? saves() : menu()} />}>
      <Show when={!onSaved()} fallback={button(SAVED_SORTS[props.savedSort], "Sort", saves())}>
        {/* A narrow window keeps the same choices, the time range among them, in one menu. */}
        <div class="hidden items-center gap-1 @5xl:flex">
          <Segmented label="Sort" value={sort()} onChange={setSort} options={sorts()} />
          <Show when={ranged()}>{button(PERIODS[period()], "Time", periods())}</Show>
        </div>
        <div class="@5xl:hidden">
          {button(sorts().find((s) => s.value === sort())?.label ?? SORTS.hot, "Sort", menu())}
        </div>
      </Show>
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
                action: "Save",
                initial: from,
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
                icon: <Icon of={Pencil} />,
                onSelect: () =>
                  setAsking({
                    feed: {
                      id: feed()!.id,
                      name: feed()!.name,
                      subreddits: feed()!.subreddits ?? [],
                    },
                  }),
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
    ];
  };
  return (
    <>
      <Show when={trail().length}>
        <Button variant="ghost" label="Back" class="-ml-2 shrink-0" onClick={back}>
          <Icon of={ArrowLeft} />
        </Button>
      </Show>
      <Show
        when={here() !== SAVED}
        fallback={
          <CollectionMenu
            reddit={props.reddit}
            collection={props.collection}
            onCollection={props.onCollection}
          />
        }
      >
        <Show
          when={spot().q && searchable(here())}
          fallback={
            <>
              <Show when={!spot().q && props.about?.icon}>
                <img src={props.about!.icon} alt="" class="size-8 shrink-0 rounded-full" />
              </Show>
              <div class="min-w-0">
                <h2 class="truncate text-base leading-5 font-semibold">{title()}</h2>
                <Show when={!spot().q && props.about?.members}>
                  <p class="truncate text-xs leading-4 text-muted tabular-nums">
                    {compact(props.about!.members)} members
                  </p>
                </Show>
              </div>
            </>
          }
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
    </>
  );
}

/** Reddit's controls: Places, then Sort and View. */
export function Tools(props: Sorting & { reddit: Reddit }) {
  return (
    <>
      <Popup
        title="Places"
        placement="bottom-end"
        class="w-72"
        tall
        trigger={(p) => (
          <Button {...p} variant="ghost" label="Places">
            <Icon of={Compass} />
          </Button>
        )}
      >
        {(close) => <Places reddit={props.reddit} onPick={close} />}
      </Popup>
      <SortControls savedSort={props.savedSort} onSavedSort={props.onSavedSort} />
      <ViewPopup />
    </>
  );
}
