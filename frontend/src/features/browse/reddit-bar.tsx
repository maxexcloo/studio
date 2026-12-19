import {
  ArrowLeft,
  ChevronDown,
  Ellipsis,
  ExternalLink,
  ListPlus,
  Pencil,
  RefreshCw,
  Star,
  SquareCheck,
  Trash2,
  X,
} from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { RedditSubredditInfo } from "../../data/plugins/reddit/queries";
import { desktop } from "../../lib/viewport";
import { useDeleteCollection } from "../../queries/browse";
import { Button } from "../../ui/button";
import { ToggleChip } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { Sheet } from "../../ui/sheet";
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

export const SAVED_SORTS = {
  saved: "Last Saved",
  new: "Newest",
  top: "Top",
  title: "Title",
} as const;
export type SavedSort = keyof typeof SAVED_SORTS;

/** Sort and, where it ranks one, the time range: sorts in view where there is room, else one menu. */
function SortControls(props: { savedSort: SavedSort; onSavedSort: (sort: SavedSort) => void }) {
  const searching = () => !!spot().q && spot().place !== SAVED;
  const user = () => memberOf(spot().place)?.kind === "user";
  const sorts = () =>
    searching()
      ? choices(SEARCH_SORTS)
      : choices(SORTS).filter((s) => !user() || s.value !== "rising");
  const sort = () => (searching() ? prefs.searchSort : prefs.sort);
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
  const menu = (): MenuItem[] => [
    ...sorts().map((s, i) => ({
      label: s.label,
      section: i === 0 ? "Sort" : undefined,
      checked: s.value === sort(),
      // Its time range follows in the same menu.
      keepOpen: searching() || timed(s.value as Sort),
      onSelect: () => setSort(s.value),
    })),
    ...(ranged() ? periods().map((p, i) => ({ ...p, section: i === 0 ? "Time" : undefined })) : []),
  ];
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
    <Show
      when={spot().place !== SAVED}
      fallback={button(
        SAVED_SORTS[props.savedSort],
        "Sort",
        choices(SAVED_SORTS).map((s) => ({
          label: s.label,
          checked: s.value === props.savedSort,
          onSelect: () => props.onSavedSort(s.value),
        })),
      )}
    >
      <Show
        when={desktop()}
        fallback={button(
          ranged()
            ? `${sorts().find((s) => s.value === sort())?.label} · ${PERIODS[period()]}`
            : (sorts().find((s) => s.value === sort())?.label ?? SORTS.hot),
          "Sort",
          menu(),
        )}
      >
        {/* A narrow content column keeps the same choices in a menu. */}
        <div class="hidden @4xl:block">
          <Segmented label="Sort" value={sort()} onChange={setSort} options={sorts()} />
        </div>
        <div class="@4xl:hidden">
          {button(sorts().find((s) => s.value === sort())?.label ?? SORTS.hot, "Sort", menu())}
        </div>
        <Show when={ranged()}>{button(PERIODS[period()], "Time", periods())}</Show>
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

/** Where Reddit is, what it can do there, and how it is sorted and shown; it stays in view over the posts. */
export function Bar(props: {
  reddit: Reddit;
  about?: RedditSubredditInfo;
  selecting: boolean;
  onSelecting: () => void;
  onRefresh: () => void;
  collection: string;
  onCollection: (name: string) => void;
  savedSort: SavedSort;
  onSavedSort: (sort: SavedSort) => void;
}) {
  const [picking, setPicking] = createSignal(false);
  const [deleting, setDeleting] = createSignal<string>();
  const remove = useDeleteCollection();
  const feed = () => props.reddit.feeds().find((f) => feedPlace(f) === spot().place);
  const title = () =>
    spot().q && (spot().everywhere || !spot().place)
      ? "All of Reddit"
      : placeLabel(spot().place, props.reddit.feeds());
  const here = () => spot().place;
  const more = (): MenuItem[] => [
    { label: "Refresh", icon: <Icon of={RefreshCw} />, onSelect: () => props.onRefresh() },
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
    ...(here() === SAVED
      ? []
      : [
          {
            label: "Open First",
            checked: prefs.home === here(),
            onSelect: () => savePrefs({ home: prefs.home === here() ? "" : here() }),
          },
          {
            label: "Open on Reddit",
            icon: <Icon of={ExternalLink} />,
            divider: true,
            onSelect: () =>
              void window.open(
                redditUrl(props.reddit.redlib(), path()),
                "_blank",
                "noopener,noreferrer",
              ),
          },
        ]),
  ];
  return (
    <div class="@container sticky top-0 z-(--layer-raised) -mx-(--media-inset) shrink-0 bg-(--surface-translucent) px-(--page-inset) pb-2 backdrop-blur-(--blur-surface)">
      <div class="flex min-h-11 items-center gap-1">
        <Show when={trail().length}>
          <Button variant="ghost" label="Back" class="-ml-1 shrink-0" onClick={back}>
            <Icon of={ArrowLeft} />
          </Button>
        </Show>
        <Show
          when={!desktop()}
          fallback={
            <div class="flex min-w-0 items-center gap-2 px-1">
              <Show when={!spot().q && props.about?.icon}>
                <img src={props.about!.icon} alt="" class="size-8 shrink-0 rounded-full" />
              </Show>
              <div class="min-w-0">
                <h2 class="truncate text-base leading-5 font-semibold">{title()}</h2>
                <Show when={!spot().q && props.about?.members}>
                  <p class="truncate text-xs text-muted tabular-nums">
                    {compact(props.about!.members)} members
                  </p>
                </Show>
              </div>
            </div>
          }
        >
          <Button
            variant="ghost"
            aria-label={`Places: ${title()}`}
            class="min-w-0 shrink px-2"
            onClick={() => setPicking(true)}
          >
            <span class="truncate text-base font-semibold">{title()}</span>
            <Icon of={ChevronDown} class="shrink-0 opacity-60" />
          </Button>
        </Show>
        <Show when={desktop()}>
          <PlaceActions reddit={props.reddit} />
        </Show>
        <div class="ml-auto flex shrink-0 items-center gap-1">
          <Show when={desktop()}>
            <SortControls savedSort={props.savedSort} onSavedSort={props.onSavedSort} />
          </Show>
          <ViewPopup />
          <Button
            variant={props.selecting ? "secondary" : "ghost"}
            label="Select"
            aria-pressed={props.selecting ? "true" : "false"}
            onClick={() => props.onSelecting()}
          >
            <Icon of={SquareCheck} />
          </Button>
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
      </div>
      <Show when={!desktop() || spot().q || here() === SAVED}>
        <div class="flex flex-wrap items-center gap-2">
          <Show when={!desktop()}>
            <SortControls savedSort={props.savedSort} onSavedSort={props.onSavedSort} />
            <div class="order-1 ml-auto flex items-center gap-1 empty:hidden">
              <PlaceActions reddit={props.reddit} />
            </div>
          </Show>
          <Show when={spot().q}>
            <Button
              variant="secondary"
              size="sm"
              class="min-w-0 max-w-full"
              aria-label={`Clear Search ${spot().q}`}
              onClick={() => go({ q: "" })}
            >
              <span class="truncate">“{spot().q}”</span>
              <Icon of={X} />
            </Button>
            <Show when={searchable(here())}>
              <Segmented
                label="Search In"
                value={listing().everywhere ? "all" : "here"}
                onChange={(v) => go({ q: spot().q, everywhere: v === "all" })}
                options={[
                  {
                    value: "here",
                    label: (
                      <span class="block max-w-32 truncate">
                        {placeLabel(here(), props.reddit.feeds())}
                      </span>
                    ),
                  },
                  { value: "all", label: "All Reddit" },
                ]}
              />
            </Show>
          </Show>
          <Show when={here() === SAVED}>
            <Show when={props.reddit.collections().length > 1}>
              <div role="radiogroup" aria-label="Collection" class="flex flex-wrap gap-2">
                <For each={["", ...props.reddit.collections()]} keyed={(c) => c}>
                  {(c) => (
                    <ToggleChip
                      radio
                      pressed={props.collection === c()}
                      onChange={() => props.onCollection(c())}
                    >
                      {c() || "All"}
                    </ToggleChip>
                  )}
                </For>
              </div>
            </Show>
            <Show when={props.collection && props.collection !== SAVED_LIST}>
              <Button
                variant="ghost"
                label="Rename Collection"
                onClick={() => setAsking({ rename: props.collection })}
              >
                <Icon of={Pencil} />
              </Button>
              <Button
                variant="ghost"
                label="Delete Collection"
                onClick={() => setDeleting(props.collection)}
              >
                <Icon of={Trash2} />
              </Button>
            </Show>
          </Show>
        </div>
      </Show>
      <Sheet open={picking()} onOpenChange={setPicking} title="Places" tall>
        <Places reddit={props.reddit} onPick={() => setPicking(false)} />
      </Sheet>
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
        {`Posts only in “${deleting()}” leave your saved posts.`}
      </Confirm>
    </div>
  );
}
