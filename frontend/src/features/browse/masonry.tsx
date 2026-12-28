import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, onSettled } from "solid-js";

import { attached } from "../../lib/ref";
import { createVirtualizer } from "../../lib/virtual";
import { deal, dealt, rememberDeal, type Deal } from "./deal";
import { scrollerOf } from "./frame";
import { warmImages } from "./warm";

const GAP = 8;
/** The height of a band, the unit the masonry virtualises. */
const BAND = 400;

/** Where a listing sits: its width, its top within the scroller, and that scroller. */
export type Placed = {
  box: () => { width: number; top: number };
  scroller: () => HTMLElement | undefined;
};

/** Measures the element `ref` is given to as it mounts, resizes or is moved by what loads above it. */
export function createPlaced(): Placed & { ref: (el: HTMLElement) => void } {
  const [box, setBox] = createSignal<{ width: number; top: number }>(
    { width: 0, top: 0 },
    { equals: (a, b) => a.width === b.width && a.top === b.top },
  );
  const [scroller, setScroller] = createSignal<HTMLElement | undefined>(undefined);
  let root: HTMLElement | undefined;
  const measure = () => {
    // Hidden, it keeps the layout it had.
    if (!root?.clientWidth) return;
    const at = scrollerOf(root);
    if (!at) return;
    setScroller(at);
    setBox({
      width: root.clientWidth,
      // The document's own box moves as it scrolls; a pane's stays.
      top:
        root.getBoundingClientRect().top +
        at.scrollTop -
        (at === document.scrollingElement ? 0 : at.getBoundingClientRect().top),
    });
  };
  // Laid out as it mounts, so a listing come back to never shows a frame without its tiles.
  onSettled(measure);
  const ref = attached((el: HTMLElement) => {
    root = el;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    // What loads above the listing, such as Saved's searches, moves it down.
    const raf = requestAnimationFrame(() => {
      const around = el.closest("[data-browse-scroller]");
      if (around) watch.observe(around);
    });
    return () => {
      cancelAnimationFrame(raf);
      watch.disconnect();
    };
  });
  return { box, scroller, ref };
}

/**
 * A virtual masonry: each tile joins the shortest lane and stays in it, so neither a page joining
 * the end nor a picture's shape arriving moves a tile to another lane.
 */
export function Masonry<T>(props: {
  items: T[];
  keyOf: (item: T) => string;
  placed: Placed;
  columns: number;
  /** Tiles meet without gaps, as a phone's photo grid. */
  flush: boolean;
  /** Every tile is as tall as the next. */
  square: boolean;
  height: (item: T, lane: number) => number;
  /** An item's thumbnail, loaded ahead of the scroll. */
  thumbnail: (item: T) => string | undefined;
  /** Hears a thumbnail's shape as it loads ahead, for a source that doesn't give it. */
  onShape?: (item: T, ratio: number) => void;
  children: (item: () => T) => JSX.Element;
}) {
  let last: Deal | undefined;
  const grid = createMemo(() => {
    const { width } = props.placed.box();
    const columns = props.columns;
    const gap = props.flush ? 0 : GAP;
    const lane = (width - gap * (columns - 1)) / columns;
    // Tiles without gaps meet on whole pixels, so no seam shows between them.
    const edge = (at: number) => (gap ? at * (lane + gap) : Math.round(at * lane));
    const bands: { item: T; left: number; top: number; width: number; height: number }[][] = [];
    if (!width) return { bands, height: 0, count: 0 };
    const tiles = props.items.map((item) => ({
      item,
      key: props.keyOf(item),
      height: Math.round(props.height(item, lane)),
    }));
    const first = tiles[0]?.key;
    // Even squares have nothing to wait for, and keep their rows as one goes.
    const made = deal(
      tiles,
      columns,
      gap,
      props.square ? undefined : (dealt(columns, first) ?? last),
    );
    if (first !== undefined && !props.square) rememberDeal(first, (last = made));
    for (const [i, { item, key, height }] of tiles.entries()) {
      const top = made.tops[i]!,
        at = made.lanes.get(key)!;
      const band = Math.floor(top / BAND);
      while (bands.length <= band) bands.push([]);
      const left = edge(at);
      const width = gap ? lane : edge(at + 1) - left;
      bands[band]!.push({ item, left, top: top - band * BAND, width, height });
    }
    return { bands, height: made.height, count: Math.ceil(made.height / BAND) };
  });
  const rows = createVirtualizer(
    () => props.placed.scroller(),
    () => ({
      sizes: Array.from({ length: grid().count }, (_, i) =>
        Math.min(BAND, grid().height - i * BAND),
      ),
      scrollMargin: props.placed.box().top,
    }),
  );
  // Three screens past the bands mounted, read only as the scroll crosses into a new band.
  const lastBand = createMemo(() => rows.items().at(-1)?.index);
  createEffect(
    () => ({ last: lastBand(), bands: grid().bands }),
    ({ last, bands }) => {
      if (last === undefined) return;
      const ahead = bands.slice(last + 1, last + 1 + Math.ceil((3 * innerHeight) / BAND));
      for (const { item } of ahead.flat())
        warmImages([props.thumbnail(item)], false, (ratio) => props.onShape?.(item, ratio));
    },
  );
  return (
    <div class="relative shrink-0" style={{ height: `${grid().height}px` }}>
      <For each={rows.items()} keyed={(r) => r.index}>
        {(row) => (
          <div
            class="absolute inset-x-0 top-0"
            style={{ transform: `translateY(${row().index * BAND}px)` }}
          >
            <For each={grid().bands[row().index] ?? []} keyed={(t) => props.keyOf(t.item)}>
              {(tile) => (
                <div
                  class="absolute"
                  style={{
                    left: `${tile().left}px`,
                    top: `${tile().top}px`,
                    width: `${tile().width}px`,
                    height: `${tile().height}px`,
                  }}
                >
                  {props.children(() => tile().item)}
                </div>
              )}
            </For>
          </div>
        )}
      </For>
    </div>
  );
}
