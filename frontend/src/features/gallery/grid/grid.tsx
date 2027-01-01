import { useNavigate } from "@solidjs/router";
import { Columns2, PenLine } from "lucide";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";

import type { StoreJob, StoreMedia } from "../../../api/types.gen";
import { GALLERIES, galleryPage, type Scope } from "../../../app/gallery/gallery-state";
import { selecting, selection, selectionMenu } from "../../../app/gallery/selected";
import { page } from "../../../app/pages/pages";
import { viewerPath } from "../../../app/viewer/viewer-link";
import { desktop } from "../../../lib/screen/viewport";
import { watchAbove } from "../../../lib/scroll/above";
import { offsetOf, placeOf, programmaticScroll } from "../../../lib/scroll/document-scroll";
import { nextScrollFrame, onScrollFrame } from "../../../lib/scroll/scroll-frame";
import { createVirtualizer } from "../../../lib/scroll/virtual";
import { dayLabel } from "../../../lib/values/format";
import { useRating } from "../../../queries/media/media";
import type { Model } from "../../../queries/models/models";
import { scaled, tileGap } from "../../../theme/presets";
import { icon } from "../../../ui/marks/icon";
import type { Layout as TileLayout, TileShow } from "../../../ui/media/tile-view";
import { ContextMenu } from "../../../ui/menus/context-menu";
import { openRename } from "../../items/dialogs/dialogs";
import { comparisonOf, ofChats, stacked } from "../../items/facts/stands-for";
import { useItemContext } from "../../items/menus/action-menus";
import type { Motion } from "../layout/deal";
import { createHeldPlace, type Place } from "../layout/hold-place";
import {
  BAND,
  type Box,
  type Cell,
  dayAt,
  HEADING,
  layout,
  type Layout,
  LINE,
  LINE_MIN_WIDTH,
  rowsAhead,
} from "../layout/layout";
import { fonts, lineRows } from "../layout/line-rows";
import { type Differs, lineOf } from "../tile/differences";
import { registerReveal } from "../tile/reveal";
import { sameDetail, Tile, tileDetail, tileTime } from "../tile/tile";
import { useTileDetails } from "../tile/tile-details";
import { useGridInput } from "./grid-input";
import { today } from "./today";

/**
 * `read`'s value as of its last settling. Query data refetching (a next page, an event's refresh)
 * marks everything that reads it pending, and the Loading boundary tracks each such reader; tiles
 * that read these copies instead are never pending.
 */
function createSettled<T>(read: () => T) {
  const [value, setValue] = createSignal({ is: untrack(read) });
  createEffect(read, (is) => void setValue({ is }));
  return () => value().is;
}

type GridProps = {
  kind: Scope;
  cells: Cell[];
  days: boolean;
  columns: number;
  /** Default's masonry, or even squares (a phone's edge to edge); a feed is one column. */
  layout: TileLayout;
  /** What tiles show of their badges, actions and captions. */
  show: TileShow;
  /** Model names for captions; the line under a tile by item id. */
  models?: Model[];
  lines: ReadonlyMap<number, string>;
  /** What each tile differs in from its run, for a phone's badge and Details. */
  differs: ReadonlyMap<number, Differs>;
  /** Why Dream set an item aside by itself, by item id, above its tile's caption. */
  reasons?: ReadonlyMap<number, string>;
  /** Upscales in progress, by the item they upscale. */
  upscaling: ReadonlyMap<number, StoreJob>;
  scroller: () => HTMLElement;
  /** Whether its page shows: a phone's page that has given up the window is hidden. */
  shown: boolean;
  /** The page's pane, given rather than looked up, as the grid can mount before it is attached. */
  pane: HTMLElement;
  /** Asks for the next page as the end comes near, and again while it stays near once there is `more` to ask for. */
  onEnd: () => void;
  /** Whether a next page can be asked for: there is one, and nothing is loading. */
  more: boolean;
  /** Asks for newer items as the start comes near; a date jump pages them in above. */
  onStart?: () => void;
  /** A date jump's day: the grid lands on it once laid out, holding its place even at the top while items load above it. */
  jump?: string;
  /** The tile a reload comes back to, and where it was. */
  back?: Place;
  /** Exposes the rows, for the date scrubber's jumps and thumb. */
  ref?: (api: GridApi) => void;
  /** Opens an item in place of its own viewer address, as a list the gallery holds back does. */
  onOpen?: (m: StoreMedia) => void;
  /** Accepts an item held back from the gallery: Accept takes Dislike's place on its tile and joins its menu. */
  onAccept?: (m: StoreMedia) => unknown;
  /** The folded run or chat dealt out in place, by its tile's item. */
  pile?: number;
  /** A dealt-out pile's last tile loaded, and what loads its next page once that tile is drawn. */
  dealtEnd?: { id: number; load: () => void };
};

export type GridApi = {
  hasDay: (day: string) => boolean;
  scrollToDay: (day: string) => boolean;
  /** The day at a scroll offset and how far through it the view is. */
  place: (scrolled: number) => { day: string; f: number } | undefined;
  /** The tile whose place the grid holds; none at its top. */
  held: () => Place | undefined;
};
type Placed = { item: StoreMedia; box: Box };
const EMPTY = layout([], 0, 1, 0);

/**
 * The virtualised masonry grid. One delegated handler serves every tile: a tap opens the viewer
 * at once (or selects while selecting), a phone hold starts selecting, and the context menu acts
 * on the tile it was opened on.
 */
/** A tile that stands for a run (View › Runs). */
const inRuns = (m: StoreMedia) => stacked(m) && !ofChats(m) && !comparisonOf(m);

export function Grid(props: GridProps) {
  const context = useItemContext({
    keys: "gallery",
    // oxlint-disable-next-line solid/reactivity -- read as a menu opens
    accept: (m) => props.onAccept && (() => props.onAccept!(m)),
  });
  const rating = useRating();
  const [width, setWidth] = createSignal(0);
  const [margin, setMargin] = createSignal(0);
  // Tiles within the first screen load first; read once, as reading it can force a layout.
  const fold = innerHeight;
  const cells = createSettled(() => props.cells),
    lines = createSettled(() => props.lines),
    differs = createSettled(() => props.differs),
    upscaling = createSettled(() => props.upscaling),
    show = createSettled(() => props.show),
    models = createSettled(() => props.models && new Map(props.models.map((m) => [m.id, m])));
  // A grid whose page is hidden keeps its layout: measuring it would force a layout of what opens.
  // One mounted ahead of its first visit is laid out once, so a swipe finds its first screen drawn.
  const shown = () => props.shown;
  // Items' sizes and dates are read untracked: they never change, and subscribing to each would
  // make every page's arrival settle them all.
  const [release, setRelease] = createSignal(0);
  let font = 0,
    made: readonly unknown[] = [],
    motion: Motion | undefined,
    dealing: typeof import("../layout/deal") | undefined,
    releasing = false;
  const built = createMemo((prev?: Layout) => {
    if (!width()) return EMPTY;
    if (prev?.rows.length && !shown()) return prev;
    // Lines measured in the fallback font are measured afresh.
    const kept = font === (font = fonts()) ? prev : undefined;
    const from = [
      cells(),
      width(),
      props.columns,
      props.days ? scaled(HEADING[desktop() ? 1 : 0]) : 0,
      lines(),
      tileGap(),
      scaled(LINE),
      desktop(),
      props.layout === "grid",
      release(),
    ] as const;
    // Shown again with nothing changed, it stands: laying it out afresh would read the scroller,
    // forcing a layout as its page arrives.
    if (kept && from.every((value, i) => value === made[i])) return kept;
    made = from;
    const [all, wide, columns, heading, held, gap, line, large, even] = from;
    // The view's top in the grid: changes above it keep the tiles after them as they were. A
    // jump's newer pages arrive above it even at its top. Releasing clears held seams cleanly.
    const scrolled = offsetOf(props.scroller());
    const drop = releasing;
    releasing = false;
    const top = drop ? 0 : Math.max(scrolled - margin(), scrolled > 0 || props.jump ? 1 : 0);
    const next = untrack(() =>
      layout(all, wide, columns, heading, held, kept, lineRows, top, {
        gap,
        line,
        square: even && !large,
        even: even && large,
        label: scaled(HEADING[large ? 1 : 0]),
      }),
    );
    // A pile dealt out or folded moves the tiles on from where they were.
    motion = prev && dealing?.motionOf(prev, next);
    return next;
  });
  const rows = () => built().rows;
  // A tile's differences line, as tall as the layout made room for under its picture.
  const tileLine = (id: number, width: number) => {
    const text = width >= LINE_MIN_WIDTH ? lines().get(id) : undefined;
    return text ? { text, height: lineRows(text, width) * scaled(LINE) } : undefined;
  };
  /** How an item's caption shows, and with it its differences: a sound always has them, having no picture to tell it by. */
  const captions = (m: StoreMedia) => (m.kind === "audio" ? "always" : show().captions);
  /** What a tile's differences say, under it or in its badge. */
  const said = (m: StoreMedia, width: number) => {
    const d = differs().get(m.id);
    if (props.reasons?.has(m.id) || captions(m) === "never") return undefined;
    return desktop() && captions(m) === "always" ? tileLine(m.id, width) && d?.parts : d?.badge;
  };
  const { pin, place: held } = createHeldPlace(
    () => props.scroller(),
    margin,
    () => props.jump,
    built,
    shown,
    untrack(() => props.back),
  );
  // Releases held seams once the user scrolls back up to a seam (or reaches the top), so gaps
  // left above a held seam close cleanly instead of staying frozen on screen.
  let lastScrolled = 0;
  createEffect(built, () => {
    if (shown()) lastScrolled = offsetOf(props.scroller());
  });
  createEffect(
    () => (shown() ? props.scroller() : undefined),
    (el) => {
      if (!el) return;
      lastScrolled = offsetOf(el);
      return onScrollFrame(el, (scrolled) => {
        if (programmaticScroll()) {
          lastScrolled = scrolled;
          return;
        }
        const up = scrolled < lastScrolled;
        lastScrolled = scrolled;
        const current = built();
        if (!current.resume.holds.size) return;
        if (scrolled <= 0 && !props.jump) {
          releasing = true;
          setRelease((n) => n + 1);
          return;
        }
        if (!up) return;
        let seam = -1;
        for (const id of current.resume.holds.keys()) {
          const y = current.tops.get(id);
          if (y !== undefined && y > seam) seam = y;
        }
        if (seam >= 0 && scrolled <= seam + margin()) {
          releasing = true;
          setRelease((n) => n + 1);
        }
      });
    },
  );
  const sizes = createMemo(() => rows().map((r) => r.height));
  const order = createMemo(() => {
    const all = cells();
    return untrack(() => all.map((c) => c.item.id));
  });
  let grid!: HTMLDivElement;
  const virtual = createVirtualizer(
    () => (shown() ? props.scroller() : undefined),
    () => ({
      sizes: sizes(),
      scrollMargin: margin(),
    }),
  );
  // The rows drawn: those in view, or, before the page first shows, its first screen and what lies
  // around where it was left. A page just shown keeps the rows it had until the virtualiser has
  // measured its new scroller, so a swipe's page stays as it slid in rather than emptying and
  // building its tiles again.
  const drawn = createMemo<number[]>((was) => {
    // A list that shrank can leave the virtualiser with rows since gone.
    const count = rows().length,
      seen = virtual.items().flatMap((v) => (v.index < count ? [v.index] : []));
    if (seen.length) return seen;
    if (shown()) return was ?? [];
    const place =
      props.kind in GALLERIES ? placeOf(galleryPage(props.kind as keyof typeof GALLERIES)) : 0;
    return rowsAhead(rows(), innerHeight, place ?? 0);
  });
  // Tiles render flat by item id, so a row shifting never remounts (and fades in) the tiles it
  // holds; a tile whose item and place are unchanged keeps its object, so its props don't rerun.
  let placed = new Map<number, Placed>();
  const tiles = createMemo(() => {
    const next = new Map<number, Placed>();
    for (const i of drawn()) {
      const row = rows()[i];
      for (const t of row?.tiles ?? []) {
        const item = t.cell.item,
          box = { ...t.box, top: row!.top + t.box.top },
          was = placed.get(item.id);
        const same =
          was?.item === item &&
          was.box.top === box.top &&
          was.box.left === box.left &&
          was.box.width === box.width &&
          was.box.height === box.height;
        next.set(item.id, same ? was : { item, box });
      }
    }
    placed = next;
    return [...next.values()];
  });

  createEffect(
    () => !dealing && cells().some((c) => stacked(c.item)),
    (piled) => void (piled && import("../layout/deal").then((d) => (dealing = d))),
  );
  createEffect(built, (next) => {
    const m = motion;
    if (m?.to !== next) return;
    motion = undefined;
    dealing!.deal(grid, m, (id) => placed.get(id)?.box);
  });
  // The pile keeps its place on screen as it deals out or folds.
  createEffect(
    () => props.pile,
    (now, was) => {
      const id = now ?? was;
      if (id !== undefined && now !== was) pin(id);
    },
  );
  // A memo, so only another end, or the same one drawn again, asks on: any item that arrives changes the
  // tiles, and each would ask again for a page that failed.
  const endDrawn = createMemo(() => {
    const id = props.dealtEnd?.id;
    return tiles().some((t) => t.item.id === id) ? id : undefined;
  });
  createEffect(endDrawn, (id) => {
    if (id !== undefined) untrack(() => props.dealtEnd)?.load();
  });

  // The grid's top in what scrolls: the window's when the page scrolls with it.
  // The view's height is kept with it, as the scrubber follows every frame of a scroll.
  let view = 0;
  const measure = (s: HTMLElement) => {
    if (!shown() || !grid.clientWidth) return;
    setWidth(grid.clientWidth);
    view = s.clientHeight;
    setMargin(
      grid.getBoundingClientRect().top +
        s.scrollTop -
        (s === document.scrollingElement ? 0 : s.getBoundingClientRect().top),
    );
  };
  createEffect(
    () => shown() && props.scroller(),
    (s) => void (s && measure(s)),
  );
  onSettled(() => {
    if (!shown() && grid.clientWidth) setWidth(grid.clientWidth);
    const resized = () => {
      if (shown()) measure(props.scroller());
      // One mounted while hidden has a width only once a swipe draws it.
      else if (!untrack(width) && grid.clientWidth) setWidth(grid.clientWidth);
    };
    const stop = watchAbove(grid, () => props.pane, resized);
    addEventListener("resize", resized);
    return () => {
      stop();
      removeEventListener("resize", resized);
    };
  });
  onSettled(() => {
    props.ref?.({
      hasDay: (day) => built().days.has(day),
      // The day lands where the grid starts at the top, clear of the sticky toolbar.
      scrollToDay: (day) => {
        const top = built().days.get(day);
        if (top !== undefined) props.scroller().scrollTo({ top });
        return top !== undefined;
      },
      // A line sliding from the view's top to its foot as it scrolls from the start to the end, so
      // the first and last days are reached.
      held,
      place: (scrolled) => {
        const end = built().height + margin() - view,
          y = scrolled + (end > 0 ? Math.min(1, scrolled / end) * (view - margin()) : 0);
        return dayAt(built(), y);
      },
    });
  });

  // As `endDrawn`, so scrolling on near the top doesn't ask again for a page before it that failed.
  const startNear = createMemo(() =>
    (virtual.items()[0]?.index ?? 0) < 4 ? cells()[0]?.item.id : undefined,
  );
  createEffect(startNear, (id) => {
    if (id !== undefined) nextScrollFrame(props.scroller(), (top) => top > 0 && props.onStart?.());
  });
  // Asks once the overscan reaches the last band, so the first screen loads one page. A page that
  // leaves the end near, or that a refetch cancelled, is followed by another.
  createEffect(
    () =>
      shown() &&
      props.more &&
      rows().length > 0 &&
      (virtual.items().at(-1)?.index ?? 0) >= rows().length - 1,
    (near) => {
      if (!near) return;
      // A frame later, as a page that has just landed is laid out only after its load ends.
      const frame = requestAnimationFrame(() => props.onEnd());
      return () => cancelAnimationFrame(frame);
    },
  );

  const item = (id: number) => cells().find((c) => c.item.id === id)?.item;
  const details = useTileDetails(differs);
  // Centres a tile unless all of it is in view, clear of the composer over the scroller's foot
  // (its scroll padding), instantly, from the layout, so a tile not rendered yet scrolls in too.
  const follow = (id: number) => {
    const top = built().tops.get(id);
    const height = rows()[Math.floor((top ?? 0) / BAND)]?.tiles.find((t) => t.cell.item.id === id)
      ?.box.height;
    if (top === undefined || height === undefined) return false;
    const s = props.scroller(),
      seen = s.clientHeight - (parseFloat(getComputedStyle(props.pane).scrollPaddingBottom) || 0),
      view = s.scrollTop - margin();
    if (top < view || top + height > view + seen)
      s.scrollTo({ top: Math.max(0, top + height / 2 + margin() - seen / 2), behavior: "instant" });
    return true;
  };
  // Follows a tile, then focuses it once it is rendered. A repeated reveal replaces the one waiting,
  // so the tile takes focus once and never back from where it has since moved.
  let focusing = 0;
  const reveal = (id: number) => {
    if (!follow(id)) return false;
    cancelAnimationFrame(focusing);
    focusing = requestAnimationFrame(() => {
      focusing = requestAnimationFrame(() =>
        grid.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus({ preventScroll: true }),
      );
    });
    return true;
  };
  createEffect(
    () => props.kind in GALLERIES && page() === galleryPage(props.kind as keyof typeof GALLERIES),
    (open) => (open ? registerReveal(reveal, follow) : undefined),
  );
  const navigate = useNavigate();
  // Liked while held back from the gallery, an item is accepted too.
  const star = (m: StoreMedia) =>
    props.onAccept
      ? void Promise.resolve(props.onAccept(m)).then(() => rating.star(m))
      : rating.star(m);
  const input = useGridInput(
    () => props.kind,
    item,
    order,
    reveal,
    pin,
    () => props.onOpen,
    (m) => {
      if (rating.held(m) || upscaling().has(m.id)) return undefined;
      const on = m.verdict !== "star";
      star(m);
      return on;
    },
  );
  const { target } = input;
  return (
    <ContextMenu
      items={() =>
        selecting(props.kind)
          ? (selectionMenu()?.() ?? [])
          : target()
            ? context(target()!, {
                select: () => input.select(target()!),
                href: viewerPath(target()!),
                open: [
                  ...(comparisonOf(target()!)
                    ? [
                        {
                          label: "Open Comparison",
                          icon: icon(Columns2),
                          onSelect: () => navigate(comparisonOf(target()!)!),
                        },
                      ]
                    : []),
                  ...(desktop() ? [] : [details.row(target()!)]),
                ],
                record: inRuns(target()!)
                  ? [
                      {
                        label: "Run Title & Notes…",
                        icon: icon(PenLine),
                        onSelect: () => openRename(target()!, true),
                      },
                    ]
                  : [],
              })
            : []
      }
    >
      <div
        ref={grid}
        {...input.handlers}
        class="relative w-full touch-pan-x touch-pan-y no-callout pointer-coarse:select-none"
        // From the layout rather than the virtualiser, so a place held as items arrive above it isn't
        // clamped to the height before them.
        style={{ height: `${built().height}px` }}
      >
        <For each={drawn()} keyed={(i) => i}>
          {(i) => (
            <Show when={rows()[i()]}>
              {(row) => (
                <div
                  class="absolute inset-x-0 top-0 h-0"
                  style={{ transform: `translateY(${row().top}px)` }}
                >
                  <For each={row().headings}>
                    {(h) => (
                      <h2
                        class={[
                          "absolute flex items-end pb-1.5 text-sm font-bold font-stretch-ultra-expanded md:pb-2",
                          "px-(--media-text-inset)",
                          { "inset-x-0": h.left === undefined },
                        ]}
                        style={{
                          top: `${h.top}px`,
                          height: `${h.height}px`,
                          ...(h.left === undefined
                            ? {}
                            : { left: `${h.left}px`, width: `${h.width}px` }),
                        }}
                      >
                        <span class="truncate">{h.label ?? (today(), dayLabel(h.at))}</span>
                      </h2>
                    )}
                  </For>
                </div>
              )}
            </Show>
          )}
        </For>
        <For each={tiles()} keyed={(t) => t.item.id}>
          {(t) => {
            const id = untrack(() => t().item.id);
            // An event can remake every list these read, so a tile's words change only as they do.
            const detail = createMemo(
              () =>
                (inRuns(t().item) && t().item.setNotes) ||
                tileDetail(t().item, models(), t().box.width, said(t().item, t().box.width)),
              { equals: sameDetail },
            );
            const badge = createMemo(() => lineOf(differs().get(id)?.badge ?? []));
            const line = createMemo(() => tileLine(id, t().box.width), {
              equals: (a, b) => a?.text === b?.text && a?.height === b?.height,
            });
            const el = (
              <Tile
                item={t().item}
                box={t().box}
                square={props.layout === "grid"}
                show={show()}
                // A run's tile is told by the run: its title, and its notes where it has them.
                title={inRuns(t().item) ? t().item.setTitle : undefined}
                detail={detail()}
                runTime={tileTime(t().item)}
                byDay={props.days}
                selecting={selecting(props.kind)}
                selected={selection(props.kind).has(t().item.id)}
                eager={t().box.top < fold}
                upscale={upscaling().get(t().item.id)}
                held={rating.held(t().item)}
                reason={props.reasons?.get(t().item.id)}
                badge={badge()}
                line={line()}
                onStar={star}
                onHide={rating.hide}
                onAccept={props.onAccept}
                open={props.pile === t().item.id}
              />
            ) as HTMLElement;
            onCleanup(() => motion && dealing!.putBack(grid, motion, el, id));
            return el;
          }}
        </For>
      </div>
      <details.Sheet />
    </ContextMenu>
  );
}
