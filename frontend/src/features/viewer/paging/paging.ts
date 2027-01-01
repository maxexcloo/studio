import type PhotoSwipe from "photoswipe";
import type { SlideData } from "photoswipe";

import type { StoreMedia } from "../../../api/types.gen";
import type { useMediaList } from "../../../queries/media/media";
import { slide } from "../stage/slides";

/** What an open viewer pages through: a gallery list, or one known by its ids (`listed.ts`), which also loads backwards. */
export type Source = Pick<
  ReturnType<typeof useMediaList>,
  "hasNextPage" | "isFetchingNextPage" | "isFetchNextPageError" | "isPending" | "isSuccess"
> & {
  data?: { pages: { items: StoreMedia[] | null }[] };
  fetchNextPage: (options?: { cancelRefetch: boolean }) => unknown;
  hasPreviousPage?: boolean;
  isFetchingPreviousPage?: boolean;
  fetchPreviousPage?: () => unknown;
};

/** The list's loaded items; a failed next page keeps the pages before it. */
export const loaded = (source: Source) =>
  source.isSuccess || source.isFetchNextPageError
    ? (source.data?.pages.flatMap((p) => p.items ?? []) ?? [])
    : [];

/**
 * Loads the next page once `index` is within a few items of the loaded end, and the one before near the
 * start. The gallery beneath may have just asked for the same page, which is then left to land.
 */
export function loadNear(source: Source, index: number, count: number) {
  if (index > count - 4 && source.hasNextPage && !source.isFetchingNextPage)
    void source.fetchNextPage({ cancelRefetch: false });
  if (index < 4 && source.hasPreviousPage && !source.isFetchingPreviousPage)
    void source.fetchPreviousPage?.();
}

/**
 * The loaded items after the last open one the pages still hold, in the list's own order, so new
 * pages extend the open viewer whatever the sort.
 */
export function later(items: StoreMedia[], pages: StoreMedia[]) {
  const open = new Set(items.map((m) => m.id));
  for (let k = items.length - 1; k >= 0; k--) {
    const at = pages.findIndex((m) => m.id === items[k].id);
    if (at >= 0) return pages.slice(at + 1).filter((m) => !open.has(m.id));
  }
  return [];
}

/** The loaded items before the first open one the pages still hold: results that arrived since it opened. */
export function earlier(items: StoreMedia[], pages: StoreMedia[]) {
  const open = new Set(items.map((m) => m.id));
  for (const m of items) {
    const at = pages.findIndex((p) => p.id === m.id);
    if (at >= 0) return pages.slice(0, at).filter((p) => !open.has(p.id));
  }
  return [];
}

/**
 * Adds items at the front of the open viewer without moving it: PhotoSwipe places slides by their
 * scroll position, not their index, so shifting the indices leaves the shown slide where it is.
 */
export function prepend(viewer: PhotoSwipe, items: StoreMedia[], more: StoreMedia[]) {
  const n = more.length;
  if (!n) return;
  items.unshift(...more);
  (viewer.options.dataSource as SlideData[]).unshift(...more.map(slide));
  viewer.currIndex += n;
  viewer.potentialIndex += n;
  for (const h of viewer.mainScroll.itemHolders) {
    h.el.style.display = "block";
    if (h.slide) h.slide.index += n;
  }
  for (const c of viewer.contentLoader._cachedItems) c.index += n;
  // The neighbour before the old front was left empty; dispatch change so Prev/counter update.
  viewer.refreshSlideContent(viewer.currIndex - 1);
  viewer.dispatch("change");
}

/** Adds an item at `index`, just after the slide shown or moved to; the slides kept from there on take the next index. */
export function insert(viewer: PhotoSwipe, items: StoreMedia[], index: number, m: StoreMedia) {
  items.splice(index, 0, m);
  (viewer.options.dataSource as SlideData[]).splice(index, 0, slide(m));
  for (const h of viewer.mainScroll.itemHolders)
    if (h.slide && h.slide.index >= index) h.slide.index++;
  for (const c of viewer.contentLoader._cachedItems) if (c.index >= index) c.index++;
  viewer.refreshSlideContent(index);
}

/**
 * Removes a slide the viewer has stepped off, so it can't be paged back to. The slides after it
 * take its index without moving, as in `prepend`.
 */
export function drop(viewer: PhotoSwipe, items: StoreMedia[], index: number) {
  const before = index < viewer.currIndex;
  items.splice(index, 1);
  (viewer.options.dataSource as SlideData[]).splice(index, 1);
  viewer.contentLoader.removeByIndex(index);
  if (before) {
    viewer.currIndex--;
    viewer.potentialIndex--;
    for (const h of viewer.mainScroll.itemHolders)
      if (h.slide && h.slide.index > index) h.slide.index--;
    for (const c of viewer.contentLoader._cachedItems) if (c.index > index) c.index--;
  }
  // The neighbour on its side still held it. The refresh also tells the arrows and the address.
  viewer.refreshSlideContent(viewer.currIndex + (before ? -1 : 1));
}

/** Adds items at the end of the open viewer, keeping the current slide and its zoom. */
export function extend(viewer: PhotoSwipe, items: StoreMedia[], more: StoreMedia[]) {
  if (!more.length) return;
  const end = items.length;
  items.push(...more);
  (viewer.options.dataSource as SlideData[]).push(...more.map(slide));
  for (const h of viewer.mainScroll.itemHolders) h.el.style.display = "block";
  // The neighbour past the old end was left empty, as PhotoSwipe fills no slide beyond its count.
  for (let k = end; k <= viewer.currIndex + 1; k++) viewer.refreshSlideContent(k);
  // The Next arrow, disabled at the old end, updates only on a change.
  viewer.dispatch("change");
}
