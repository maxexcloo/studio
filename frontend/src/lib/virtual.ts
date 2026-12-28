import { createEffect, createSignal } from "solid-js";

import { offsetOf } from "./document-scroll";
import { onScrollFrame } from "./scroll-frame";

/** A row drawn: its place in the list and where it starts in the scroller. */
type Row = { index: number; start: number };

/** How many rows past each edge of the view are drawn. */
const OVERSCAN = 3;

/**
 * The first and last rows to draw for a view `height` tall at `top`, given where each row starts and,
 * last, where the list ends; none for an empty list or a view without height.
 */
export function rowsInView(starts: number[], top: number, height: number) {
  const count = starts.length - 1;
  if (count < 1 || !height) return undefined;
  let low = 0,
    high = count - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle]! <= top) low = middle;
    else high = middle - 1;
  }
  let last = low;
  while (last < count - 1 && starts[last + 1]! < top + height) last++;
  return { first: Math.max(low - OVERSCAN, 0), last: Math.min(last + OVERSCAN, count - 1) };
}

/** The rows in view as a signal, for a list whose row heights are known, `scrollMargin` down its scroller. */
export function createVirtualizer(
  scroller: () => HTMLElement | undefined,
  options: () => { sizes: number[]; scrollMargin: number },
) {
  const [items, setItems] = createSignal<Row[]>([]);
  let starts: number[] = [],
    height = 0,
    first: number | undefined,
    last: number | undefined;
  const show = (top: number, changed = false) => {
    const seen = rowsInView(starts, top, height);
    if (!changed && seen?.first === first && seen?.last === last) return;
    first = seen?.first;
    last = seen?.last;
    const rows: Row[] = [];
    if (seen)
      for (let i = seen.first; i <= seen.last; i++) rows.push({ index: i, start: starts[i]! });
    setItems(rows);
  };
  // Without a scroller, as while its page is hidden, it keeps its rows.
  createEffect(scroller, (el) => {
    if (!el) return;
    // The document scroller's size is the window's.
    const page = el === document.scrollingElement;
    const measure = () => (height = page ? innerHeight : el.offsetHeight);
    const resized = () => {
      measure();
      show(offsetOf(el));
    };
    measure();
    const stop = onScrollFrame(el, (top) => show(top));
    const watch = new ResizeObserver(resized);
    if (page) addEventListener("resize", resized);
    else watch.observe(el);
    return () => {
      stop();
      watch.disconnect();
      removeEventListener("resize", resized);
    };
  });
  createEffect(
    () => ({ ...options(), el: scroller() }),
    ({ sizes, scrollMargin, el }) => {
      if (!el) return;
      starts = [scrollMargin];
      for (const size of sizes) starts.push(starts.at(-1)! + size);
      // Where the scroller has just been moved to, so its rows are drawn before the scroll's event.
      show(offsetOf(el), true);
    },
  );
  return { items };
}
