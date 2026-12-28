import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  Loading,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";

import { warmPlaceholders } from "../../api/media";
import type { StoreJob } from "../../api/types.gen";
import { queries } from "../../data/core";
import { useBack } from "../../lib/back";
import { documentScroller } from "../../lib/document-scroll";
import { leftAt, onLeave } from "../../lib/left";
import { desktop } from "../../lib/viewport";
import { queryClient, ready, shared } from "../../queries/client";
import { same } from "../../queries/job-batch";
import { useItems, useMediaList } from "../../queries/media";
import { useModels } from "../../queries/models";
import { useObserved, useObservedPages } from "../../queries/observed";
import { useMe, usePreferences } from "../../queries/settings";
import { useCollections } from "../../queries/views";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { page, TABS } from "../shell/pages";
import { warmPages } from "../shell/warm";
import { differences, lineOf } from "./differences";
import { filterOf, meaningFilter, narrowed, pileFilter } from "./filters";
import { Grid, type GridApi } from "./grid";
import type { Place } from "./hold-place";
import type { Cell } from "./layout";
import { NothingYet } from "./nothing-yet";
import { Review } from "./review-preload";
import { selecting } from "./selection-state";
import { Skeleton } from "./skeleton";
import {
  byDay,
  choices,
  GALLERIES,
  columnsOf,
  pile,
  setPile,
  setTransient,
  transient,
  type Kind,
  type Transient,
  galleryPage,
} from "./state";
import { galleryShow } from "./view-menu";

// The scrubber shows only on long lists by date, so its code waits for one.
const Scrubber = lazy(() => import("./scrubber").then((m) => ({ default: m.Scrubber })));
const SelectionBar = lazy(() => import("./selection").then((m) => ({ default: m.SelectionBar })));
/** A list as a reload finds it again: the tile it held, how much had loaded in all and from that tile on, and any date jump. */
type Left = Place & { list: string; loaded: number; rest: number; jump: Transient["jump"] };
/** The list without a date jump, which moves where it starts rather than what it holds. */
const whole = (kind: Kind) =>
  filterOf(kind, choices(kind), { ...transient(kind), jump: undefined });
// A date jump the page was left in goes back before any list is read.
const lefts = new Map(
  (Object.keys(GALLERIES) as Kind[]).map((kind) => {
    const left = leftAt<Left>(kind);
    if (left?.jump && left.list === JSON.stringify(whole(kind)))
      setTransient(kind, { ...transient(kind), jump: left.jump });
    return [kind, left] as const;
  }),
);
const ACTIVE = ["queued", "running", "cancelling"];

/** Active upscale jobs shared across mounted galleries so non-upscale job ticks never wake them. */
const activeUpscales = shared(() => {
  const queue = useObserved(() => queries.queueJobs());
  const list = createMemo(
    () =>
      (queue.isSuccess ? queue.data : []).filter(
        (j) => j.action === "upscale" && j.parentId && ACTIVE.includes(j.status),
      ),
    { equals: same },
  );
  return createMemo(() => new Map<number, StoreJob>(list().map((j) => [j.parentId!, j])));
});

/** The grid of finished results, with the date scrubber and the selection bar. */
export function Results(props: {
  kind: Kind;
  scroller: () => HTMLElement;
  pane: HTMLElement;
  /** Undefined until the timeline first arrives. */
  days: { period: string; items: number }[] | undefined;
}) {
  const c = () => choices(props.kind);
  // Once, for the list the page was left on.
  const back = untrack(() => {
    const left = lefts.get(props.kind);
    lefts.delete(props.kind);
    return left?.list === JSON.stringify(whole(props.kind)) ? left : undefined;
  });
  const ids = () => (transient(props.kind).ids ?? "").split(",").map(Number).filter(Boolean);
  const list = useMediaList(() => filterOf(props.kind, c(), transient(props.kind)));
  const listed = useItems(ids);
  const jumped = () => transient(props.kind).jump;
  const review = () => c().view === "review";
  const label = () => TABS[galleryPage(props.kind)].label;
  const collections = useCollections();
  const collectionGone = () =>
    c().view.startsWith("collection:") &&
    ready(collections)?.every((x) => `collection:${x.id}` !== c().view);
  // Items before a date jump in the list's order, read backwards from the jump; without a jump this is the main list's own (cached) query.
  const newerFilter = (t: Transient) => {
    if (!t.jump) return filterOf(props.kind, c(), t);
    const rest = whole(props.kind);
    return c().sort === "oldest"
      ? { ...rest, until: String(t.jump.from), sort: "newest" }
      : { ...rest, from: String(t.jump.until), sort: "oldest" };
  };
  const newer = useMediaList(() => newerFilter(transient(props.kind)));
  const me = useMe();
  const upscales = activeUpscales(),
    prefs = usePreferences(),
    models = useModels();
  const listedItems = createMemo(() =>
    ids().length
      ? (listed.data ?? [])
      : [...(jumped() ? newer.items().reverse() : []), ...list.items()],
  );
  // The run, chat or comparison dealt out in place, and its items; without one, the list's own query.
  const opened = () => {
    const p = pile(props.kind);
    return p && ["runs", "chats", "comparisons"].includes(c().view) ? p : undefined;
  };
  const dealt = useMediaList(() =>
    opened() ? pileFilter(opened()!) : filterOf(props.kind, c(), transient(props.kind)),
  );
  // After a reload the list loads as far as the tile it was left at before any show, with as much after
  // it as had loaded, up to a page, or the view couldn't scroll there, however many arrived above it
  // meanwhile; or a page past what had, should it have gone.
  const reach = ({ id, loaded, rest }: Left) => {
    const at = listedItems().findIndex((m) => m.id === id);
    return at < 0 ? loaded + 100 : at + Math.min(rest, 100);
  };
  const returning = createMemo<boolean>(
    (was = !!back) =>
      was &&
      !review() &&
      // A date picked meanwhile leaves the place for another list.
      jumped()?.day === back!.jump?.day &&
      // First, as reading the items waits for the first page, before which there is no next.
      listedItems().length < reach(back!) &&
      list.hasNextPage &&
      !list.isFetchNextPageError,
  );
  createEffect(
    () => returning() && !list.isFetchingNextPage,
    (on) => void (on && more()),
  );
  // Its items follow its tile, all but the one the tile shows.
  const fanned = createMemo(() => {
    const p = opened();
    return p ? dealt.items().filter((m) => m.id !== p.id) : [];
  });
  const items = createMemo(() => {
    const all = listedItems(),
      at = all.findIndex((m) => m.id === opened()?.id);
    return at < 0 ? all : [...all.slice(0, at + 1), ...fanned(), ...all.slice(at + 1)];
  });
  // A pile folds as the list changes under it; Back and Escape (`keys.tsx`) fold it too.
  createEffect(
    () => JSON.stringify(filterOf(props.kind, c(), transient(props.kind))),
    (_, was) => void (was && setPile(props.kind)),
  );
  useBack(
    () => !!opened(),
    () => setPile(props.kind),
  );
  // What the search describes follows what its words find, once all of that has loaded, so it never
  // holds that up.
  const meaning = createMemo(
    () =>
      !ids().length && list.isSuccess && !list.isPlaceholderData && !list.hasNextPage
        ? meaningFilter(props.kind)
        : undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const described = useObservedPages(() => ({
    ...queries.media(meaning() ?? filterOf(props.kind, c(), transient(props.kind))),
    enabled: !!meaning(),
  }));
  // The search model has no room for now; the list refreshes itself once it has.
  const unread = () => !!meaning() && !!described.data?.pages[0]?.pending;
  createEffect(
    () => (review() ? [] : items()),
    (list) => warmPlaceholders([...list]),
  );
  const cells = createMemo((): Cell[] => {
    if (review()) return [];
    const from = opened(),
      dealtIds = new Set(fanned().map((m) => m.id));
    const worded = items(),
      listed = new Set(worded.map((m) => m.id));
    const more = (meaning() && described.data?.pages.flatMap((p) => p.items ?? [])) || [];
    return [
      ...worded.map((item) => ({
        item,
        ...(dealtIds.has(item.id) && { from }),
      })),
      ...more.filter((m) => !listed.has(m.id)).map((item) => ({ item, under: "Similar" })),
    ];
  });
  createEffect(
    () => props.kind,
    (kind) =>
      onLeave(kind, () => {
        // On its way to another day, the tile held is still the last list's.
        if (review() || !shown() || jumping()) return;
        // Left again before it is back, it still goes where it was going.
        if (returning()) return back;
        const held = grid?.held();
        if (!held) return;
        const all = listedItems();
        return {
          ...held,
          list: JSON.stringify(whole(kind)),
          loaded: all.length,
          rest: all.length - all.findIndex((m) => m.id === held.id),
          jump: jumped(),
        } satisfies Left;
      }),
  );
  // Once this page's first thumbnail has loaded (or it has none) and the browser is idle, the
  // other pages' code and data are fetched, so they don't compete with the first screen.
  const [thumbs, setThumbs] = createSignal(false);
  createEffect(
    () => list.isSuccess && me.isSuccess && (thumbs() || !cells().length),
    (ready) => (ready ? warmPages() : undefined),
  );
  // Items are read untracked: their settings never change, and subscribing to every one would
  // make each page's arrival settle them all.
  const differs = createMemo(() => {
    if (review()) return new Map();
    const all = cells();
    return untrack(() => differences(all));
  });
  // Desktop writes them under the pictures unless Show › Differences is Never; a phone tile shows
  // a badge instead.
  const lines = createMemo(() => {
    if (review()) return new Map<number, string>();
    return new Map(
      desktop() && galleryShow(prefs.data).differences !== "never"
        ? [...differs()].map(([id, d]) => [id, lineOf(d.parts)] as const).filter(([, line]) => line)
        : [],
    );
  });
  let grid: GridApi | undefined;
  // Hidden PageStack tabs skip masonry layout and virtualiser work until shown again.
  const shown = () =>
    desktop() ? page() === galleryPage(props.kind) : props.scroller() === documentScroller();
  const scrubbing = () => (props.days?.length ?? 0) > 1 && byDay(c());
  const moreDealt = () => {
    if (dealt.hasNextPage && !dealt.isFetchingNextPage) void dealt.fetchNextPage();
  };
  const more = () => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  };
  const moreNewer = () => {
    if (jumped() && newer.hasNextPage && !newer.isFetchingNextPage) void newer.fetchNextPage();
  };
  // A day not yet loaded restarts the list there, with the days before it paging in above. Until
  // that list arrives the one before it still shows, so a day picked there must replace the jump
  // on its way rather than scroll what it is about to take the place of.
  let restart: string | undefined;
  let jumps: { day: string; queryKey: readonly unknown[] }[] = [];
  const jump = (day: string) => {
    if ((!restart || grid?.hasDay(restart)) && grid?.scrollToDay(day)) return;
    restart = undefined;
    if (day === props.days?.[0]?.period) {
      setTransient(props.kind, { ...transient(props.kind), jump: undefined });
      props.scroller().scrollTo({ top: 0 });
      return;
    }
    restart = day;
    const [y, m, d] = day.split("-").map(Number);
    const to = {
      ...transient(props.kind),
      jump: {
        day,
        from: new Date(y, m - 1, d).getTime(),
        until: new Date(y, m - 1, d + 1).getTime(),
      },
    };
    setTransient(props.kind, to);
    jumps = jumps.filter((j) => j.day !== day);
    for (const filter of [filterOf(props.kind, c(), to), newerFilter(to)])
      jumps.push({ day, queryKey: queries.media(filter).queryKey });
    props.scroller().scrollTo({ top: 0 });
  };
  const jumping = () => {
    const day = jumped()?.day;
    return !!day && !grid?.hasDay(day) && list.isFetching && !list.isFetchingNextPage;
  };
  // A day's lists go once another day's have taken their place: a long look by date passes many.
  createEffect(
    () => jumped()?.day,
    (day) => {
      jumps = jumps.filter((j) => {
        if (j.day === day || j.day === restart) return true;
        queryClient.removeQueries({ exact: true, queryKey: j.queryKey, type: "inactive" });
        return !!queryClient.getQueryState(j.queryKey);
      });
    },
  );
  return (
    <Show
      when={c().view !== "review"}
      fallback={
        // The deck brings its own gutter, as in Dream, so it takes back the page's.
        <div class="-mx-(--page-inset) flex min-h-96 flex-1 flex-col overflow-clip">
          <Loading fallback={<LoadingState label="Loading Review" />}>
            <Review
              items={items()}
              scope={JSON.stringify(filterOf(props.kind, c(), transient(props.kind)))}
              page={galleryPage(props.kind)}
              empty={
                list.hasNextPage ? (
                  <LoadingState label="Loading Review" />
                ) : (
                  <Empty>All Caught Up</Empty>
                )
              }
              onLow={more}
            />
          </Loading>
        </div>
      }
    >
      <Show
        when={cells().length}
        fallback={
          <Switch fallback={<NothingYet label={label()} />}>
            {/* Similar's item has no vector yet; the list refreshes itself once it has. */}
            <Match when={list.data?.pages[0]?.pending}>
              <Empty>Not Ready Yet</Empty>
            </Match>
            <Match when={meaning() && described.isLoading}>
              <LoadingState label="Searching" />
            </Match>
            {/* A saved view outlives the collection it was saved in. */}
            <Match when={collectionGone()}>
              <Empty>Collection Deleted</Empty>
            </Match>
            <Match when={unread()}>
              <Empty>Similar Not Ready Yet</Empty>
            </Match>
            <Match when={narrowed(props.kind)}>
              <Empty>No Matches</Empty>
            </Match>
            <Match when={c().view === "comparisons"}>
              <Empty>No Comparisons</Empty>
            </Match>
            <Match when={c().view === "liked"}>
              <Empty>Nothing Liked</Empty>
            </Match>
            <Match when={c().view === "disliked"}>
              <Empty>Nothing Disliked</Empty>
            </Match>
            <Match when={c().view === "imported"}>
              <Empty>No Imports</Empty>
            </Match>
            <Match when={c().view === "civitai"}>
              <Empty>No Civitai Imports</Empty>
            </Match>
            <Match when={c().view === "reddit"}>
              <Empty>No Reddit Imports</Empty>
            </Match>
            <Match when={c().view === "uploads"}>
              <Empty>No Uploads</Empty>
            </Match>
            <Match when={c().view === "archived"}>
              <Empty>Nothing Archived</Empty>
            </Match>
            <Match when={c().view === "dream"}>
              <Empty>No Dream Results</Empty>
            </Match>
            <Match when={c().view.startsWith("collection:")}>
              <Empty>No {label()}</Empty>
            </Match>
          </Switch>
        }
      >
        {/* The grid waits for the timeline: the scrubber it may bring narrows the grid. */}
        <Show
          when={props.days && !returning()}
          fallback={
            <Skeleton
              columns={columnsOf(c())}
              days={byDay(c())}
              scrubber={byDay(c())}
              compactDays={prefs.data?.compactDays === true}
              cells={cells()}
              lines={lines()}
            />
          }
        >
          <div
            ref={(el) =>
              el.addEventListener("load", () => setThumbs(true), { capture: true, once: true })
            }
            // Tiles reach the layout's media inset; headings keep the page's.
            class={{
              "-mx-(--media-text-inset)": c().layout !== "feed",
              // A feed's one column reads as Browse's does.
              "mx-auto w-full max-w-2xl": c().layout === "feed",
              "pr-8": desktop() && scrubbing(),
              "opacity-60 transition-opacity":
                list.isFetching && !list.isFetchingNextPage && list.isPlaceholderData,
            }}
          >
            <Grid
              kind={props.kind}
              cells={cells()}
              days={byDay(c())}
              columns={columnsOf(c())}
              layout={c().layout}
              show={galleryShow(prefs.data)}
              compactDays={prefs.data?.compactDays === true}
              models={models.isSuccess ? models.data : undefined}
              lines={lines()}
              differs={differs()}
              upscaling={upscales()}
              scroller={props.scroller}
              shown={shown()}
              pane={props.pane}
              onEnd={more}
              more={list.hasNextPage && !list.isFetching && !list.isFetchNextPageError}
              onStart={moreNewer}
              pile={opened()?.id}
              dealtEnd={fanned().length ? { id: fanned().at(-1)!.id, load: moreDealt } : undefined}
              jump={jumped()?.day}
              back={back}
              ref={(g) => (grid = g)}
            />
          </div>
        </Show>
        <Show when={unread()}>
          <p role="status" class="py-4 text-center text-sm text-muted">
            Similar Not Ready Yet
          </p>
        </Show>
        <Show when={list.isFetchingNextPage}>
          <LoadingState label="Loading More" />
        </Show>
        <Show when={list.isFetchNextPageError}>
          <Empty
            class="py-6"
            action={
              <Button variant="secondary" onClick={() => void list.fetchNextPage()}>
                Try Again
              </Button>
            }
          >
            Couldn't load more.
          </Empty>
        </Show>
      </Show>
      <Show when={scrubbing()}>
        <Loading fallback={null}>
          <Scrubber
            days={props.days ?? []}
            scroller={props.scroller}
            shown={shown()}
            place={(top) => grid?.place(top)}
            jump={jump}
            jumping={jumping}
          />
        </Loading>
      </Show>
      <Show when={page() === galleryPage(props.kind) && shown() && selecting(props.kind)}>
        {/* Its own boundary, so Select takes effect at once rather than once the bar's code arrives. */}
        <Loading fallback={null}>
          <Show when={items()}>
            {(listed) => <SelectionBar kind={props.kind} items={listed()} />}
          </Show>
        </Loading>
      </Show>
    </Show>
  );
}
