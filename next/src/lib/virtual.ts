import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  Virtualizer,
  type VirtualItem,
} from "@tanstack/virtual-core";
import { createEffect, createSignal, onSettled } from "solid-js";

/** TanStack Virtual for Solid 2 (@tanstack/solid-virtual targets Solid 1): visible rows and total size as signals. */
export function createVirtualizer(
  scroller: () => HTMLElement | undefined,
  options: () => { sizes: number[]; scrollMargin: number },
) {
  const [items, setItems] = createSignal<VirtualItem[]>([], { ownedWrite: true });
  const [total, setTotal] = createSignal(0, { ownedWrite: true });
  const sync = (v: Virtualizer<HTMLElement, Element>) => {
    setItems(v.getVirtualItems());
    setTotal(v.getTotalSize());
  };
  const v = new Virtualizer<HTMLElement, Element>({
    count: 0,
    estimateSize: () => 0,
    overscan: 3,
    getScrollElement: () => scroller() ?? null,
    scrollToFn: elementScroll,
    observeElementRect,
    observeElementOffset,
    onChange: sync,
  });
  createEffect(options, ({ sizes, scrollMargin }) => {
    v.setOptions({
      ...v.options,
      count: sizes.length,
      estimateSize: (i) => sizes[i],
      scrollMargin,
    });
    v.measure();
    v._willUpdate();
    sync(v);
  });
  onSettled(() => v._didMount());
  return { items, total };
}
