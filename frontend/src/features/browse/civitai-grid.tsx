import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, onCleanup, untrack } from "solid-js";

import { onScrollFrame } from "../../lib/scroll-frame";
import { desktop } from "../../lib/viewport";
import { createVirtualizer } from "../../lib/virtual";
import { viewEnter } from "../../theme/motion";
import { view, type Size } from "./civitai-options";
import { scrollerOf } from "./frame";

const GAP = 8;
/** The height of a band, the unit the grid virtualises. */
const BAND = 400;
/** The narrowest a tile gets on desktop, and how many fit a phone's width. */
const WIDTHS: Record<Size, number> = { small: 150, medium: 210, large: 320 };
const PHONE: Record<Size, number> = { small: 3, medium: 2, large: 1 };
/** Where each listing was left, so returning to it from Studio or another tab lands there. */
const places = new Map<string, number>();

/**
 * A virtual masonry, one column wide as a feed: each tile joins the shortest lane, so a page joining
 * the end moves nothing already on screen. It keeps its place in the listing `place` names.
 */
export function Masonry<T extends { key: string }>(props: {
  items: T[];
  place: string;
  height: (item: T, lane: number) => number;
  children: (item: () => T) => JSX.Element;
}) {
  const place = untrack(() => props.place);
  const left = places.get(place) ?? 0;
  const [box, setBox] = createSignal<{ width: number; top: number }>(
    { width: 0, top: 0 },
    { equals: (a, b) => a.width === b.width && a.top === b.top, ownedWrite: true },
  );
  const [scroller, setScroller] = createSignal<HTMLElement | undefined>(undefined, {
    ownedWrite: true,
  });
  const grid = createMemo(() => {
    const { width } = box();
    const columns =
      view.display === "feed"
        ? 1
        : desktop()
          ? Math.max(2, Math.floor((width + GAP) / (WIDTHS[view.size] + GAP)))
          : PHONE[view.size];
    const lane = (width - GAP * (columns - 1)) / columns;
    const lanes = Array<number>(columns).fill(0);
    const bands: { item: T; left: number; top: number; height: number }[][] = [];
    if (width)
      for (const item of props.items) {
        const top = Math.min(...lanes),
          at = lanes.indexOf(top),
          height = Math.round(props.height(item, lane));
        const band = Math.floor(top / BAND);
        while (bands.length <= band) bands.push([]);
        bands[band]!.push({ item, left: at * (lane + GAP), top: top - band * BAND, height });
        lanes[at] = top + height + GAP;
      }
    const height = Math.max(0, Math.max(...lanes) - GAP);
    return { bands, lane, height, count: Math.ceil(height / BAND) };
  });
  const rows = createVirtualizer(scroller, () => ({
    sizes: Array.from({ length: grid().count }, (_, i) => Math.min(BAND, grid().height - i * BAND)),
    scrollMargin: box().top,
  }));
  let root!: HTMLElement;
  const mount = (el: HTMLElement) => {
    root = el;
    const measure = () => {
      const at = scrollerOf(el);
      if (!at) return;
      setScroller(at);
      setBox({
        width: el.clientWidth,
        // The document's own box moves as it scrolls; a pane's stays.
        top:
          el.getBoundingClientRect().top +
          at.scrollTop -
          (at === document.scrollingElement ? 0 : at.getBoundingClientRect().top),
      });
    };
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    // What loads above the grid, such as Saved's searches, moves it down.
    requestAnimationFrame(() => {
      const around = el.closest("[data-browse-scroller]");
      if (around) watch.observe(around);
    });
    onCleanup(() => watch.disconnect());
  };
  // Back to where the listing was left once it is laid out, and only then noting where it goes.
  createEffect(
    () => (box().width ? scroller() : undefined),
    (el) => {
      if (!el) return;
      el.scrollTop = left;
      return onScrollFrame(el, (top) => places.set(place, top));
    },
  );
  createEffect(
    () => view.display,
    () => viewEnter(root),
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
                    width: `${grid().lane}px`,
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
