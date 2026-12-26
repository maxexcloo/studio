import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  untrack,
} from "solid-js";

import { columnsOn } from "../../lib/columns";
import { onScrollFrame } from "../../lib/scroll-frame";
import { createVirtualizer } from "../../lib/virtual";
import { fadeIn } from "../../theme/motion";
import { scrollerOf } from "../browse/frame";
import { flush, view } from "./civitai-options";

const GAP = 8;
/** The height of a band, the unit the grid virtualises. */
const BAND = 400;
/** Where each listing was left, so returning to it from Studio or another tab lands there. */
const places = new Map<string, number>();

const MAX_WARMED = 500;
const warmed = new Set<string>();
/** Loads thumbnails ahead of the tiles that show them, each once, so scrolling lands on pictures. */
function warm(thumbnails: (string | undefined)[]) {
  for (const src of thumbnails) {
    if (!src || warmed.has(src)) continue;
    if (warmed.size >= MAX_WARMED) warmed.delete(warmed.values().next().value!);
    warmed.add(src);
    new Image().src = src;
  }
}

/**
 * A virtual masonry, one column wide as a feed: each tile joins the shortest lane, so a page joining
 * the end moves nothing already on screen. It keeps its place in the listing `place` names.
 */
export function Masonry<T extends { key: string }>(props: {
  items: T[];
  place: string;
  height: (item: T, lane: number) => number;
  /** An item's thumbnail, loaded ahead of the scroll. */
  thumbnail: (item: T) => string | undefined;
  children: (item: () => T) => JSX.Element;
}) {
  const place = untrack(() => props.place);
  // A listing come back to shows as it was left, without the fade a new one arrives with.
  let back = places.has(place);
  const left = places.get(place) ?? 0;
  places.set(place, left);
  const [box, setBox] = createSignal<{ width: number; top: number }>(
    { width: 0, top: 0 },
    { equals: (a, b) => a.width === b.width && a.top === b.top, ownedWrite: true },
  );
  const [scroller, setScroller] = createSignal<HTMLElement | undefined>(undefined, {
    ownedWrite: true,
  });
  const grid = createMemo(() => {
    const { width } = box();
    const columns = view.display === "feed" ? 1 : columnsOn(view.columns);
    const gap = flush() ? 0 : GAP;
    const lane = (width - gap * (columns - 1)) / columns;
    // Tiles without gaps meet on whole pixels, so no seam shows between them.
    const edge = (at: number) => (gap ? at * (lane + gap) : Math.round(at * lane));
    const lanes = Array<number>(columns).fill(0);
    const bands: { item: T; left: number; top: number; width: number; height: number }[][] = [];
    if (width)
      for (const item of props.items) {
        const top = Math.min(...lanes),
          at = lanes.indexOf(top),
          height = Math.round(props.height(item, lane));
        const band = Math.floor(top / BAND);
        while (bands.length <= band) bands.push([]);
        const left = edge(at);
        const width = gap ? lane : edge(at + 1) - left;
        bands[band]!.push({ item, left, top: top - band * BAND, width, height });
        lanes[at] = top + height + gap;
      }
    const height = Math.max(0, Math.max(...lanes) - gap);
    return { bands, height, count: Math.ceil(height / BAND) };
  });
  const rows = createVirtualizer(scroller, () => ({
    sizes: Array.from({ length: grid().count }, (_, i) => Math.min(BAND, grid().height - i * BAND)),
    scrollMargin: box().top,
  }));
  // Three screens past the bands mounted, read only as the scroll crosses into a new band.
  const last = createMemo(() => rows.items().at(-1)?.index);
  createEffect(
    () => ({ last: last(), bands: grid().bands }),
    ({ last, bands }) => {
      if (last === undefined) return;
      const ahead = bands.slice(last + 1, last + 1 + Math.ceil((3 * innerHeight) / BAND));
      warm(ahead.flatMap((band) => band.map((tile) => props.thumbnail(tile.item))));
    },
  );
  let root!: HTMLElement;
  const measure = () => {
    // Hidden, it keeps the layout it had.
    if (!root.clientWidth) return;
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
  const mount = (el: HTMLElement) => {
    root = el;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    // What loads above the grid, such as Saved's searches, moves it down.
    const raf = requestAnimationFrame(() => {
      const around = el.closest("[data-browse-scroller]");
      if (around) watch.observe(around);
    });
    onCleanup(() => {
      cancelAnimationFrame(raf);
      watch.disconnect();
    });
  };
  // Back to where the listing was left once it is laid out, and only then noting where it goes.
  createEffect(
    () => (box().width ? scroller() : undefined),
    (el) => {
      if (!el) return;
      el.scrollTop = places.get(place) ?? left;
      return onScrollFrame(el, (top) => void (root.clientWidth && places.set(place, top)));
    },
  );
  createEffect(
    () => view.display,
    () => {
      if (!back) fadeIn(root);
      back = false;
    },
  );
  return (
    <div
      ref={mount}
      class={["relative shrink-0", { "mx-auto w-full max-w-2xl": view.display === "feed" }]}
      style={{ height: `${grid().height}px` }}
    >
      <For each={rows.items()} keyed={(r) => r.index}>
        {(row) => (
          <div
            class="absolute inset-x-0 top-0"
            style={{ transform: `translateY(${row().index * BAND}px)` }}
          >
            <For each={grid().bands[row().index] ?? []} keyed={(t) => t.item.key}>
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
