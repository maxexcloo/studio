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
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import {
  choices,
  GALLERIES,
  setTransient,
  transient,
  type Kind,
  type Transient,
  galleryPage,
} from "../../app/gallery/gallery-state";
import { selecting } from "../../app/gallery/selected";
import { landed, page } from "../../app/pages/pages";
import { Review } from "../../app/pages/slots";
import { queries } from "../../data/cache/queries";
import { useBack } from "../../lib/history/back";
import { leftAt, onLeave } from "../../lib/history/left";
import { desktop } from "../../lib/screen/viewport";
import { documentScroller } from "../../lib/scroll/document-scroll";
import { useMe, usePreferences } from "../../queries/account/settings";
import { queryClient, ready, shared } from "../../queries/client/client";
import { useObserved } from "../../queries/client/observed";
import { same } from "../../queries/jobs/job-batch";
import { useCollections } from "../../queries/media/collections";
import { useItems, useMediaList } from "../../queries/media/media";
import { useModels } from "../../queries/models/models";
import { Button } from "../../ui/buttons/button";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { filterOf, narrowed, pileFilter } from "./filters/filters";
import { Grid, type GridApi } from "./grid/grid";
import { NothingYet } from "./grid/nothing-yet";
import { Skeleton } from "./grid/skeleton";
import { byDay, columnsOf } from "./layout/columns";
import type { Place } from "./layout/hold-place";
import { CLOSE, type Cell } from "./layout/layout";
import { pile, setPile } from "./layout/pile";
import { differences, lineOf } from "./tile/differences";
import { galleryShow } from "./views/display-rows";
import { galleryName } from "./views/outputs";

// The scrubber shows only on long lists by date, so its code waits for one.
const Scrubber = lazy(() => import("./grid/scrubber").then((m) => ({ default: m.Scrubber })));
const SelectionBar = lazy(() =>
  import("./selection/selection").then((m) => ({ default: m.SelectionBar })),
);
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
  onShown: () => () => void;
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
  const label = () => galleryName(props.kind);
  const collections = useCollections();
  const collectionGone = () =>
    c().view.startsWith("collection:") &&
    ready(collections)?.every((x) => `collection:${x.id}` !== c().view);
  // Items before a date jump in the list's order, read backwards from the jump.
  const newerFilter = ({ jump }: { jump: NonNullable<Transient["jump"]> }) => {
    const rest = whole(props.kind);
    return c().sort === "oldest"
      ? { ...rest, until: String(jump.from), sort: "newest" }
      : { ...rest, from: String(jump.until), sort: "oldest" };
  };
  // Listed only while a jump is on, as `dealt` is while a pile is open: each reader of a list costs every change to it.
  const jumps = createMemo(() => !!jumped());
  let jumpedTo = untrack(jumped);
  const newer = createMemo(() =>
    jumps()
      ? useMediaList(() => newerFilter({ jump: (jumpedTo = jumped() ?? jumpedTo)! }))
      : undefined,
  );
  // Until every list a change asks for has arrived, the items before it stay.
  const waiting = () => {
    const before = newer();
    return list.isPlaceholderData || !!before?.isPending || !!before?.isPlaceholderData;
  };
  const me = useMe();
  const upscales = activeUpscales(),
    prefs = usePreferences(),
    models = useModels();
  // Only other items count as a change, here and in `fanned`: the grid answers one by asking for the
  // page before or after, so a page that failed would be asked for without end.
  const listedItems = createMemo<StoreMedia[]>(
    (was) => {
      if (ids().length) return listed.data ?? [];
      if (was && waiting()) return was;
      const before = newer();
      return before ? [...before.items().toReversed(), ...list.items()] : list.items();
    },
    { equals: same },
  );
  // The run, chat or comparison dealt out in place, and its items.
  const opened = () => {
    const p = pile(props.kind);
    return p && ["runs", "chats", "comparisons"].includes(c().view) ? p : undefined;
  };
  const deals = createMemo(() => !!opened());
  let openedAs = untrack(opened);
  const dealt = createMemo(() =>
    deals() ? useMediaList(() => pileFilter((openedAs = opened() ?? openedAs)!)) : undefined,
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
  const fanned = createMemo<StoreMedia[]>(
    () => {
      const p = opened(),
        pile = dealt();
      // Another pile's items never show as this one's; it fans out once its own arrive.
      if (!p || !pile || pile.isPending || pile.isPlaceholderData) return [];
      return pile.items().filter((m) => m.id !== p.id);
    },
    { equals: same },
  );
  const items = createMemo(() => {
    const all = listedItems(),
      at = all.findIndex((m) => m.id === opened()?.id);
    return at < 0 ? all : [...all.slice(0, at + 1), ...fanned(), ...all.slice(at + 1)];
  });
  // A pile folds as the list changes under it; Back and Escape (`selection/keys.tsx`) fold it too.
  createEffect(
    () => JSON.stringify(filterOf(props.kind, c(), transient(props.kind))),
    (_, was) => void (was && setPile(props.kind)),
  );
  useBack(
    () => !!opened(),
    () => setPile(props.kind),
  );
  // A search of several words lists its best matches first, so its days are in no order.
  const days = createMemo<boolean>((was) =>
    was !== undefined && waiting() ? was : byDay(c()) && !list.ranked(),
  );
  createEffect(
    () => (review() ? [] : items()),
    (list) => warmPlaceholders([...list]),
  );
  const cells = createMemo((): Cell[] => {
    if (review()) return [];
    const from = opened(),
      close = list.close(),
      dealtIds = new Set(fanned().map((m) => m.id));
    return items().map((item) => ({
      item,
      ...(dealtIds.has(item.id) && { from }),
      // A pile's items stay with its tile.
      ...(close.has(dealtIds.has(item.id) ? from!.id : item.id) && { under: CLOSE }),
    }));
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
    (ready) => (ready ? props.onShown() : undefined),
  );
  // Items are read untracked: their settings never change, and subscribing to every one would
  // make each page's arrival settle them all.
  const differs = createMemo(() => {
    if (review()) return new Map();
    const all = cells();
    return untrack(() => differences(all));
  });
  // Desktop writes them under the pictures while captions always show, and under a sound always; else
  // a tile's badge says them.
  const lines = createMemo(() => {
    const all = review() || !desktop() ? [] : cells();
    const always = galleryShow(prefs.data).captions === "always";
    const differ = differs();
    return untrack(
      () =>
        new Map(
          all.flatMap(({ item }) => {
            const d = always || item.kind === "audio" ? differ.get(item.id) : undefined;
            const line = d && lineOf(d.parts);
            return line ? [[item.id, line] as const] : [];
          }),
        ),
    );
  });
  let grid: GridApi | undefined;
  // Hidden PageStack tabs skip masonry layout and virtualiser work until shown again. One a slide still
  // holds isn't shown yet: measured then, its tiles would be drawn far from the view.
  const shown = () =>
    page() === galleryPage(props.kind) &&
    landed() === page() &&
    (desktop() || props.scroller() === documentScroller());
  const scrubbing = () => (props.days?.length ?? 0) > 1 && days();
  const moreDealt = () => {
    const pile = dealt();
    if (pile?.hasNextPage && !pile.isFetchingNextPage) void pile.fetchNextPage();
  };
  // The viewer over the gallery reads the same list, so a page it has just asked for isn't asked for again.
  const more = () => {
    if (list.hasNextPage && !list.isFetchingNextPage)
      void list.fetchNextPage({ cancelRefetch: false });
  };
  const moreNewer = () => {
    const before = newer();
    if (before?.hasNextPage && !before.isFetchingNextPage) void before.fetchNextPage();
  };
  // A day not yet loaded restarts the list there, with the days before it paging in above. Until
  // that list arrives the one before it still shows, so a day picked there must replace the jump
  // on its way rather than scroll what it is about to take the place of.
  let restart: string | undefined;
  let jumpLists: { day: string; queryKey: readonly unknown[] }[] = [];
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
    jumpLists = jumpLists.filter((j) => j.day !== day);
    for (const filter of [filterOf(props.kind, c(), to), newerFilter(to)])
      jumpLists.push({ day, queryKey: queries.media(filter).queryKey });
    props.scroller().scrollTo({ top: 0 });
  };
  const jumping = () => {
    const day = jumped()?.day;
    if (!day || grid?.hasDay(day)) return false;
    return waiting() || (list.isFetching && !list.isFetchingNextPage);
  };
  // A day's lists go once another day's have taken their place: a long look by date passes many.
  createEffect(
    () => jumped()?.day,
    (day) => {
      jumpLists = jumpLists.filter((j) => {
        if (j.day === day || j.day === restart) return true;
        queryClient.removeQueries({ exact: true, queryKey: j.queryKey, type: "inactive" });
        return !!queryClient.getQueryState(j.queryKey);
      });
    },
  );
  const skeleton = () => (
    <Skeleton
      columns={columnsOf(props.kind)}
      days={days()}
      scrubber={days()}
      cells={cells()}
      lines={lines()}
    />
  );
  return (
    <Show
      when={c().view !== "review"}
      fallback={
        // The deck brings its own gutter, as in Dream, so it takes back the page's.
        <div class="-mx-(--page-inset) flex min-h-96 flex-1 flex-col overflow-clip">
          <Loading fallback={<LoadingState label="Loading Review" />}>
            {/* A deck deals what it is given, so it never takes the list before it. */}
            <Show when={!waiting()} fallback={<LoadingState label="Loading Review" />}>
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
            </Show>
          </Loading>
        </div>
      }
    >
      <Show
        when={cells().length}
        fallback={
          <Switch fallback={<NothingYet label={label()} />}>
            {/* What the last list lacked says nothing of the one on its way. */}
            <Match when={waiting()}>{skeleton()}</Match>
            {/* Similar's item has no vector yet; the list refreshes itself once it has. */}
            <Match when={list.data?.pages[0]?.pending}>
              <Empty>Not Ready Yet</Empty>
            </Match>
            {/* A saved view outlives the collection it was saved in. */}
            <Match when={collectionGone()}>
              <Empty>Collection Deleted</Empty>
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
        <Show when={props.days && !returning()} fallback={skeleton()}>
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
              "transition-opacity": true,
              // An answer already on its way back dims nothing.
              "opacity-60 delay-100": waiting(),
            }}
          >
            <Grid
              kind={props.kind}
              cells={cells()}
              days={days()}
              columns={columnsOf(props.kind)}
              layout={c().layout}
              show={galleryShow(prefs.data)}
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
