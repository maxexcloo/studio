import { Text, Title } from "@mantine/core";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { MediaItem } from "../../../../shared/media";
import { DateScrubber, type GallerySection } from "./DateScrubber";
import { dayHeading, mediaDay } from "./mediaLabels";
import { mediaIdentity } from "./mediaSource";
import { MediaTile } from "./MediaTile";
import type { GalleryDate } from "./queries";
import { useWarmUpscale } from "./UpscaleControls";
import { useGalleryLayout, useHoldToSelect, useScrollAnchor } from "./useGalleryLayout";
import type { GallerySelection, SelectionActions } from "./useGallerySelection";

import classes from "./MediaGrid.module.css";

interface GalleryViewProps {
  items: MediaItem[];
  comparisonMembers: { items: ReadonlySet<string>; jobs: ReadonlySet<string> };
  /** The search, filters and mode the items answer: new results lay out afresh. */
  results: string;
  measureWindow: RefObject<(() => void) | null>;
  open: (item: MediaItem) => void;
  selection: GallerySelection;
  focusItem: string | null;
  caption: "hover" | "pinned" | "none";
  detail: (item: MediaItem) => string;
  /** By item ID, what sets it apart from the related items beside it, shown under its tile. */
  differences?: ReadonlyMap<string, string>;
  renderActions: (
    item: MediaItem,
    opened: boolean,
    onOpenedChange: (opened: boolean) => void,
  ) => ReactNode;
  onSelectionMenu: (x: number, y: number) => void;
  onTryAgain: (item: MediaItem) => void;
  /** Items in time order: Grid heads each day and adds the date scrubber. */
  byDay?: boolean;
  timeline?: GalleryDate[];
  onDate?: (date: GalleryDate) => void;
  jumpDay?: string;
  seekPending?: boolean;
  leadingPage?: string;
}

const arrows: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

/** Where each tile sits and each day starts, in the grid's own coordinates. */
interface GridLayout {
  tiles: { top: number; left: number; height: number }[];
  /** Each day's first tile and where its heading sits; one undated section when not by day. */
  sections: (GallerySection & { first: number })[];
  height: number;
  tallest: number;
}
// A day heading's height, and the space above each day after the first.
const headingHeight = 36;
const sectionSpace = 12;
// The line under a tile that names how it differs, and the narrowest tile that shows it.
const differenceHeight = 20;
const differenceMinWidth = 150;

/** A layout being built, with each lane's next free top. */
type Building = GridLayout & { lanes: number[] };

/**
 * Adds `items` to a masonry of `columns` lanes: each tile joins the shortest lane. With `byDay`,
 * each day starts below the last one's longest lane, under its heading.
 */
function place(
  layout: Building,
  items: MediaItem[],
  columns: number,
  cell: number,
  gap: number,
  byDay: boolean,
  differences?: ReadonlyMap<string, string>,
) {
  for (const item of items) {
    const index = layout.tiles.length;
    const day = byDay ? mediaDay(item) : "";
    if (!index || day !== layout.sections.at(-1)!.day) {
      const top = index ? Math.max(...layout.lanes) - gap + sectionSpace : 0;
      layout.sections.push({ day, first: index, top });
      layout.lanes = Array(columns).fill(top + (day ? headingHeight : 0));
    }
    const lane = layout.lanes.indexOf(Math.min(...layout.lanes));
    const height = (cell * (item.height || 1024)) / (item.width || 1024);
    layout.tiles.push({ top: layout.lanes[lane], left: lane * (cell + gap), height });
    layout.lanes[lane] += height + gap + (differences?.has(item.id) ? differenceHeight : 0);
    layout.tallest = Math.max(layout.tallest, height);
  }
  layout.height = layout.tiles.length ? Math.max(...layout.lanes) - gap : 0;
  return layout;
}

const layOut = (
  items: MediaItem[],
  columns: number,
  cell: number,
  gap: number,
  byDay: boolean,
  differences?: ReadonlyMap<string, string>,
): Building =>
  place(
    { tiles: [], sections: [], height: 0, tallest: 0, lanes: [] },
    items,
    columns,
    cell,
    gap,
    byDay,
    differences,
  );

/**
 * The part of the grid within `overscan` screens of the viewport, in grid coordinates.
 * Round to steps so scrolling renders only as tiles come and go.
 */
export function useWindowSpan(
  host: RefObject<HTMLDivElement | null>,
  height: number,
  root: HTMLElement | null = null,
  overscan = 1,
  measure?: RefObject<(() => void) | null>,
) {
  const [span, setSpan] = useState({ top: 0, bottom: 0 });
  const measured = useRef(span);
  useLayoutEffect(() => {
    const step = 200;
    const scroller = root || window;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (!host.current) return;
      const view = root ? root.clientHeight : window.innerHeight;
      const offset =
        (root?.getBoundingClientRect().top ?? 0) - host.current.getBoundingClientRect().top;
      const top = Math.floor((offset - overscan * view) / step) * step;
      const bottom = Math.ceil((offset + (1 + overscan) * view) / step) * step;
      if (measured.current.top === top && measured.current.bottom === bottom) return;
      measured.current = { top, bottom };
      setSpan(measured.current);
    };
    const schedule = () => {
      frame ||= window.requestAnimationFrame(update);
    };
    if (measure)
      measure.current = () => {
        window.cancelAnimationFrame(frame);
        update();
      };
    update();
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (measure) measure.current = null;
      window.cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [host, height, root, overscan, measure]);
  return span;
}

/**
 * The rows near the view of `grid`, a CSS grid of `count` equal tiles scrolling in `root`: its
 * columns and one row's height place every row unmeasured. Padding stands in for unrendered rows;
 * WebKit's scroll anchoring would otherwise follow a tile as the rows swap and move the scroll
 * position. Until a tile is measured, the first page shows.
 */
export function useGridRows(
  grid: RefObject<HTMLDivElement | null>,
  count: number,
  root: HTMLElement | null,
) {
  const [rows, setRows] = useState({ columns: 1, pitch: 0 });
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const measure = () => {
      const style = getComputedStyle(element);
      const columns = style.gridTemplateColumns.split(" ").length;
      const tile = element.querySelector<HTMLElement>('[role="listitem"]');
      const pitch = tile ? tile.offsetHeight + (parseFloat(style.rowGap) || 0) : 0;
      setRows((last) =>
        last.columns === columns && last.pitch === pitch ? last : { columns, pitch },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [grid, root]);
  const { columns, pitch } = rows;
  const rowCount = Math.ceil(count / columns);
  // Opening renders only the rows in view; the rows either side follow a frame later.
  const [overscan, setOverscan] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOverscan(1));
    return () => cancelAnimationFrame(frame);
  }, []);
  const span = useWindowSpan(grid, rowCount * pitch, root, overscan);
  // Until a tile is measured, a few show to measure.
  const first = pitch ? Math.max(0, Math.floor(span.top / pitch)) : 0;
  const last = pitch ? Math.min(rowCount, Math.ceil(span.bottom / pitch)) : 12 / columns;
  return {
    columns,
    pitch,
    first,
    last,
    style: {
      paddingTop: first * pitch,
      paddingBottom: Math.max(0, rowCount - last) * pitch,
      overflowAnchor: "none" as const,
    },
  };
}

/** Tile starts are ordered because each tile joins the shortest lane. */
function firstAt(tiles: { top: number }[], top: number) {
  let start = 0;
  let end = tiles.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (tiles[middle].top < top) start = middle + 1;
    else end = middle;
  }
  return start;
}

/** Where the grid starts in window scroll coordinates. */
const gridTop = (host: HTMLElement) => host.getBoundingClientRect().top + window.scrollY;

/**
 * A virtualised masonry of every loaded item. In time order, it heads each day and adds the date
 * scrubber. Memoised: the gallery renders with each viewer step, the grid only as its values change.
 */
export const MediaGrid = memo(function MediaGrid({
  items,
  comparisonMembers,
  results,
  measureWindow,
  open,
  selection,
  focusItem,
  caption,
  detail,
  differences: allDifferences,
  renderActions,
  onSelectionMenu,
  onTryAgain,
  byDay = false,
  timeline,
  onDate,
  jumpDay,
  seekPending,
  leadingPage,
}: GalleryViewProps) {
  const { columns, host, width, cell, gap, anchor } = useGalleryLayout();
  useWarmUpscale();
  const gridId = useId();
  const pendingFocus = useRef<{ id: string; reveal: boolean } | null>(null);
  const [menuItem, setMenuItem] = useState<string | null>(null);
  const hold = useHoldToSelect(items, selection, setMenuItem);
  // Dense grids leave the differences out.
  const differences = cell >= differenceMinWidth ? allDifferences : undefined;
  const layout = useMemo(
    () => (width ? layOut(items, columns, cell, gap, byDay, differences) : null),
    [items, columns, cell, gap, byDay, width, differences],
  );
  const overscan = 2;
  const span = useWindowSpan(host, layout?.height || 0, null, overscan, measureWindow);
  const places = useMemo(
    () =>
      layout && new Map(layout.tiles.map((tile, index) => [mediaIdentity(items[index]), tile.top])),
    [layout],
  );
  useScrollAnchor(host, places, `${columns}:${width}:${byDay}:${results}`, leadingPage);
  const tileIndex = (id: string) => items.findIndex((item) => item.id === id);
  // Arrow keys read the latest layout, so the tiles keep one handler as pages arrive.
  const latest = useRef({ items, layout });
  latest.current = { items, layout };
  /** Scrolls a tile into view only as far as it must, as a focus move does. */
  const scrollToTile = useCallback(
    (index: number) => {
      const tile = latest.current.layout?.tiles[index];
      if (!tile || !host.current) return;
      const top = gridTop(host.current) + tile.top;
      if (top < window.scrollY) window.scrollTo({ top });
      else if (top + tile.height > window.scrollY + window.innerHeight)
        window.scrollTo({ top: top + tile.height - window.innerHeight });
    },
    [host],
  );
  const focusTile = useCallback(
    (id: string, reveal = false) => {
      const button = host.current?.querySelector<HTMLButtonElement>(
        `[data-media-id="${CSS.escape(id)}"]`,
      );
      pendingFocus.current = button ? null : { id, reveal };
      button?.focus({ preventScroll: true });
      if (reveal) button?.scrollIntoView({ block: "nearest" });
    },
    [host],
  );
  const onArrow = useCallback(
    (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const direction = arrows[event.key];
      const next = direction && latest.current.items[index + direction];
      if (!next) return;
      event.preventDefault();
      scrollToTile(index + direction);
      focusTile(next.id, true);
    },
    [scrollToTile, focusTile],
  );
  useLayoutEffect(() => {
    if (!layout) return;
    anchor((id) => {
      const tile = layout.tiles[tileIndex(id)];
      return tile && host.current
        ? { start: gridTop(host.current) + tile.top, size: tile.height }
        : undefined;
    });
  }, [layout]);
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (pending) focusTile(pending.id, pending.reveal);
  });
  // A removal passes focus to the next tile without moving the gallery. Undo hands it back
  // if focus has stayed there.
  const focused = useRef<string | null>(null);
  const displaced = useRef<{ id: string; to: string } | null>(null);
  const shownItems = useRef(items);
  useLayoutEffect(() => {
    const was = focused.current;
    const back = displaced.current;
    const before = shownItems.current;
    shownItems.current = items;
    const active = document.activeElement;
    if (
      back &&
      items.some((item) => item.id === back.id) &&
      (active === document.body || (active as HTMLElement | null)?.dataset.mediaId === back.to)
    ) {
      displaced.current = null;
      return focusTile(back.id);
    }
    if (!was || active !== document.body || items.some((item) => item.id === was)) return;
    const index = before.findIndex((item) => item.id === was);
    const next = index < 0 ? undefined : items[Math.min(index, items.length - 1)];
    if (!next) return;
    displaced.current = { id: was, to: next.id };
    focusTile(next.id);
  }, [focusTile, items]);
  // The tile the viewer closed on comes into view once, not again whenever the layout changes
  // (new work, a refresh), which would pull the page back to it.
  const shownFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!focusItem) return void (shownFocus.current = null);
    if (!layout || shownFocus.current === focusItem) return;
    const index = tileIndex(focusItem);
    if (index < 0) return;
    shownFocus.current = focusItem;
    scrollToTile(index);
    focusTile(focusItem, true);
  }, [focusItem, focusTile, layout]);
  const firstTile = layout ? firstAt(layout.tiles, span.top - layout.tallest) : 0;
  const lastTile = layout ? firstAt(layout.tiles, span.bottom) : 0;
  const within = (top: number, height: number) => top < span.bottom && top + height > span.top;
  const visibleTop = span.top + overscan * window.innerHeight;
  const visibleBottom = span.bottom - overscan * window.innerHeight;
  return (
    <>
      <div
        ref={host}
        id={gridId}
        data-gallery-view
        data-by-day={byDay || undefined}
        className={classes.grid}
        {...hold.handlers}
        onFocus={(event) => {
          const tile = [...event.currentTarget.children].find((child) =>
            child.contains(event.target),
          );
          const id = tile?.querySelector<HTMLElement>("[data-media-id]")?.dataset.mediaId;
          if (!id) return;
          focused.current = id;
          if (displaced.current?.to !== id) displaced.current = null;
        }}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
            focused.current = null;
        }}
        style={{ height: layout?.height, position: "relative", touchAction: "pan-x pan-y" }}
      >
        {layout?.sections
          .slice(
            firstAt(layout.sections, span.top - headingHeight),
            firstAt(layout.sections, span.bottom),
          )
          .map(
            (section) =>
              section.day &&
              within(section.top, headingHeight) && (
                <Title
                  key={`${section.day}:${section.first}`}
                  order={2}
                  size="h5"
                  className={classes.day}
                  style={{ transform: `translateY(${section.top}px)` }}
                >
                  {dayHeading(section.day)}
                </Title>
              ),
          )}
        {layout?.tiles.slice(firstTile, lastTile).map((tile, offset) => {
          const index = firstTile + offset;
          if (!within(tile.top, tile.height)) return null;
          const item = items[index];
          return (
            <GridCell
              key={mediaIdentity(item)}
              item={item}
              inComparison={
                Boolean(item.compared) ||
                comparisonMembers.items.has(item.id) ||
                Boolean(item.jobId && comparisonMembers.jobs.has(item.jobId))
              }
              index={index}
              left={tile.left}
              top={tile.top}
              width={cell}
              height={tile.height}
              eager={tile.top < visibleBottom && tile.top + tile.height > visibleTop}
              difference={differences?.get(item.id)}
              menuOpen={menuItem === item.id}
              setMenuItem={setMenuItem}
              onArrow={onArrow}
              open={open}
              selecting={selection.selecting}
              selected={selection.selected.has(item.id)}
              select={selection.actions}
              hold={hold}
              caption={caption}
              detail={detail}
              renderActions={renderActions}
              onSelectionMenu={onSelectionMenu}
              onTryAgain={onTryAgain}
            />
          );
        })}
      </div>
      {byDay && layout && (
        <DateScrubber
          host={host}
          gridId={gridId}
          sections={layout.sections}
          height={layout.height}
          timeline={timeline}
          onDate={onDate}
          jumpDay={jumpDay}
          seekPending={seekPending}
          results={results}
        />
      )}
    </>
  );
});

/**
 * One placed tile. Memoised: a scroll changes which tiles are placed, not the tiles themselves, so
 * only those entering the window render. Every prop is a value or a stable callback.
 */
const GridCell = memo(function GridCell({
  item,
  index,
  left,
  top,
  width,
  height,
  menuOpen,
  setMenuItem,
  onArrow,
  open,
  detail,
  difference,
  renderActions,
  ...tile
}: Pick<
  GalleryViewProps,
  "open" | "caption" | "detail" | "renderActions" | "onSelectionMenu" | "onTryAgain"
> & {
  item: MediaItem;
  inComparison: boolean;
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
  difference?: string;
  menuOpen: boolean;
  setMenuItem: (id: string | null) => void;
  onArrow: (index: number, event: KeyboardEvent<HTMLButtonElement>) => void;
  hold: ReturnType<typeof useHoldToSelect>;
  eager: boolean;
  selecting: boolean;
  selected: boolean;
  select: SelectionActions;
}) {
  return (
    <>
      <MediaTile
        {...tile}
        item={item}
        galleryTile
        // Past what the 512 px thumbnail covers, a tile shows the display copy instead.
        large={width * window.devicePixelRatio > 640}
        detail={detail(item)}
        style={{
          position: "absolute",
          top: 0,
          left,
          width,
          height,
          transform: `translateY(${top}px)`,
        }}
        onOpen={() => open(item)}
        onMenu={() => setMenuItem(item.id)}
        actions={renderActions(item, menuOpen, (opened) => setMenuItem(opened ? item.id : null))}
        onKeyDown={(event) => onArrow(index, event)}
      />
      {difference && (
        <Text
          size="xs"
          c="dimmed"
          lh={`${differenceHeight}px`}
          truncate
          title={difference}
          style={{
            position: "absolute",
            top: 0,
            left,
            width,
            transform: `translateY(${top + height}px)`,
          }}
        >
          {difference}
        </Text>
      )}
    </>
  );
});
