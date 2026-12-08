// The gallery grid's geometry: a masonry of lanes with day sections, and the window of it in view.
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

/** What placing needs of an entry: its shape and, in date order, its day. */
export interface Placeable {
  width: number;
  height: number;
  day: string;
}

export interface GridSection {
  day: string;
  /** The section's first tile. */
  first: number;
  top: number;
}

/** Where each tile sits and each day starts, in the grid's own coordinates. */
export interface GridLayout {
  tiles: { top: number; left: number; height: number }[];
  /** Each day's first tile and where its heading sits; one undated section when not by day. */
  sections: GridSection[];
  height: number;
  tallest: number;
}

// A day heading's height, and the space above each day after the first.
export const headingHeight = 36;
const sectionSpace = 12;
// The line under a tile, and the narrowest tile that shows it.
export const lineHeight = 20;
export const lineMinWidth = 150;

/**
 * A masonry of `columns` lanes: each tile joins the leftmost of the shortest lanes, with room under
 * it for its line (`lines`, by key).
 * Entries with a day start below the previous day's longest lane, under its heading.
 */
export function layOut(
  entries: (Placeable & { key: string })[],
  columns: number,
  cell: number,
  gap: number,
  lines?: ReadonlyMap<string, string>,
): GridLayout {
  const layout: GridLayout = { tiles: [], sections: [], height: 0, tallest: 0 };
  let lanes: number[] = [];
  for (const entry of entries) {
    const index = layout.tiles.length;
    if (!index || entry.day !== layout.sections.at(-1)!.day) {
      const top = index ? Math.max(...lanes) - gap + sectionSpace : 0;
      layout.sections.push({ day: entry.day, first: index, top });
      lanes = Array(columns).fill(top + (entry.day ? headingHeight : 0));
    }
    // Lanes within a gap of the shortest count as level, so a few pixels' difference doesn't
    // send the row under the shorter lanes and leave a hole at the left.
    const shortest = Math.min(...lanes);
    const lane = lanes.findIndex((top) => top <= shortest + gap);
    const height = (cell * (entry.height || 1024)) / (entry.width || 1024);
    layout.tiles.push({ top: lanes[lane], left: lane * (cell + gap), height });
    lanes[lane] += height + gap + (lines?.get(entry.key) && cell >= lineMinWidth ? lineHeight : 0);
    layout.tallest = Math.max(layout.tallest, height);
  }
  layout.height = layout.tiles.length ? Math.max(...lanes) - gap : 0;
  return layout;
}

/** The first of `starts` at or below `top`; tile starts are ordered as each joins the shortest lane. */
export function firstAt(starts: { top: number }[], top: number) {
  let start = 0;
  let end = starts.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (starts[middle].top < top) start = middle + 1;
    else end = middle;
  }
  return start;
}

/** Opening renders only what is in view; the `overscan` screens either side follow a frame later. */
export function useOpeningOverscan(overscan: number) {
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOpened(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return opened ? overscan : 0;
}

/**
 * The part of the grid within `overscan` screens of the viewport, in grid coordinates.
 * Round to screen-sized steps so scrolling commits a batch of tiles at a time, not every few pixels.
 */
export function useWindowSpan(
  host: RefObject<HTMLDivElement | null>,
  height: number,
  root: HTMLElement | null = null,
  overscan = 1,
  measureRef?: RefObject<(() => void) | null>,
) {
  const [span, setSpan] = useState({ top: 0, bottom: 0 });
  const measured = useRef(span);
  useLayoutEffect(() => {
    const scroller = root || window;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (!host.current) return;
      const view = root ? root.clientHeight : window.innerHeight;
      const offset =
        (root?.getBoundingClientRect().top ?? 0) - host.current.getBoundingClientRect().top;
      const top = Math.floor((offset - overscan * view) / view) * view;
      const bottom = Math.ceil((offset + (1 + overscan) * view) / view) * view;
      if (measured.current.top === top && measured.current.bottom === bottom) return;
      measured.current = { top, bottom };
      setSpan(measured.current);
    };
    const schedule = () => {
      frame ||= window.requestAnimationFrame(update);
    };
    if (measureRef)
      measureRef.current = () => {
        window.cancelAnimationFrame(frame);
        update();
      };
    update();
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (measureRef) measureRef.current = null;
      window.cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [host, height, root, overscan, measureRef]);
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
  const span = useWindowSpan(grid, rowCount * pitch, root, useOpeningOverscan(1));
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
