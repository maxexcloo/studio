import {
  elementScroll,
  observeElementRect,
  Virtualizer,
  type VirtualItem,
} from "@tanstack/virtual-core";
import { createEffect, createSignal, onSettled } from "solid-js";

import { offsetOf } from "./document-scroll";
import { onScrollFrame } from "./scroll-frame";

type Instance = Virtualizer<HTMLElement, Element>;

/** The scroller's size; the document scroller's is the window's. */
function observeRect(v: Instance, cb: (rect: { width: number; height: number }) => void) {
  if (v.scrollElement !== document.scrollingElement) return observeElementRect(v, cb);
  const size = () => cb({ width: innerWidth, height: innerHeight });
  size();
  addEventListener("resize", size);
  return () => removeEventListener("resize", size);
}

/** The offset from the scroller's one read a frame rather than a read per scroll event. */
function observeElementOffset(v: Instance, cb: (offset: number, scrolling: boolean) => void) {
  const el = v.scrollElement;
  if (!el) return;
  let idle = 0;
  const off = onScrollFrame(el, (top) => {
    cb(top, true);
    clearTimeout(idle);
    idle = window.setTimeout(() => cb(el.scrollTop, false), v.options.isScrollingResetDelay);
  });
  return () => {
    off();
    clearTimeout(idle);
  };
}

/** TanStack Virtual for Solid 2 (@tanstack/solid-virtual targets Solid 1): the visible rows as a signal. */
export function createVirtualizer(
  scroller: () => HTMLElement | undefined,
  options: () => { sizes: number[]; scrollMargin: number },
) {
  const [items, setItems] = createSignal<VirtualItem[]>([], { ownedWrite: true });
  const sync = (v: Instance) => setItems(v.getVirtualItems());
  const v = new Virtualizer<HTMLElement, Element>({
    count: 0,
    estimateSize: () => 0,
    overscan: 3,
    // Where the scroller already is, so taking one up never moves it.
    initialOffset: () => scroller()?.scrollTop ?? 0,
    getScrollElement: () => scroller() ?? null,
    scrollToFn: elementScroll,
    observeElementRect: observeRect,
    observeElementOffset,
    onChange: sync,
  });
  createEffect(
    () => ({ ...options(), el: scroller() }),
    ({ sizes, scrollMargin, el }) => {
      // Without a scroller, as while its page is hidden, it lets go of the last and keeps its rows.
      if (!el) return void v._willUpdate();
      v.setOptions({
        ...v.options,
        count: sizes.length,
        estimateSize: (i) => sizes[i],
        scrollMargin,
      });
      v.measure();
      // Attaches to a new scroller, such as the window once the page scrolls with it.
      v._willUpdate();
      // Where the scroller has just been moved to, so its rows are drawn before the scroll's event.
      v.scrollOffset = offsetOf(el);
      sync(v);
    },
  );
  onSettled(() => v._didMount());
  return { items };
}
