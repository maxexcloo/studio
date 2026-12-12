import type PhotoSwipe from "photoswipe";
import type { SlideData } from "photoswipe";

import type { StoreMedia } from "../../api/types.gen";
import type { useMediaList } from "../../queries/media";
import { slide } from "./slides";

type Source = ReturnType<typeof useMediaList>;

/** The list's loaded items; a failed next page keeps the pages before it. */
export const loaded = (source: Source) =>
  source.isSuccess || source.isFetchNextPageError
    ? (source.data?.pages.flatMap((p) => p.items ?? []) ?? [])
    : [];

/** Loads the next page once `index` is within a few items of the loaded end. */
export function loadNear(source: Source, index: number, count: number) {
  if (index > count - 4 && source.hasNextPage && !source.isFetchingNextPage)
    void source.fetchNextPage();
}

/**
 * The loaded items after the last open one the pages still hold, in the list's own order, so new
 * pages extend the open viewer whatever the sort and new items at the list's front stay out.
 */
export function later(items: StoreMedia[], pages: StoreMedia[]) {
  const open = new Set(items.map((m) => m.id));
  for (let k = items.length - 1; k >= 0; k--) {
    const at = pages.findIndex((m) => m.id === items[k].id);
    if (at >= 0) return pages.slice(at + 1).filter((m) => !m.deletedAt && !open.has(m.id));
  }
  return [];
}

/** Adds items at the end of the open viewer, keeping the current slide and its zoom. */
export function extend(viewer: PhotoSwipe, items: StoreMedia[], more: StoreMedia[]) {
  if (!more.length) return;
  const end = items.length;
  items.push(...more);
  (viewer.options.dataSource as SlideData[]).push(...more.map(slide));
  // The neighbour past the old end was left empty, as PhotoSwipe fills no slide beyond its count.
  for (let k = end; k <= viewer.currIndex + 1; k++) viewer.refreshSlideContent(k);
}
