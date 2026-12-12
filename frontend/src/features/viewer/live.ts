import type PhotoSwipe from "photoswipe";
import { createMemo } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { cachedMedia, useItem } from "../../queries/media";

/**
 * The open item as the cache holds it now, so verdicts and Trash show at once; the list is a
 * snapshot taken on open and holds only what the cache does not yet know.
 */
export function useLiveItem(id: () => number, list: () => StoreMedia[]) {
  const live = useItem(id);
  return createMemo(() => live.data ?? list().find((m) => m.id === id()) ?? cachedMedia(id()));
}

/** Moves off an item sent to Trash: to the next, else the previous, else closes. */
export function stepAway(viewer: PhotoSwipe, count: number) {
  if (viewer.currIndex < count - 1) viewer.next();
  else if (viewer.currIndex > 0) viewer.prev();
  else viewer.close();
}
