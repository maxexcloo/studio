import type PhotoSwipe from "photoswipe";
import { createEffect, createMemo, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { cachedMedia, lastDeleted, useItem } from "../../queries/media";

/**
 * The open item as the cache holds it now, so verdicts show at once; the list is a
 * snapshot taken on open and holds only what the cache does not yet know.
 */
export function useLiveItem(id: () => number, list: () => StoreMedia[]) {
  const live = useItem(id);
  return createMemo(() => live.data ?? list().find((m) => m.id === id()) ?? cachedMedia(id()));
}

/** Moves off a deleted item: to the next, else the previous, else closes. */
export function stepAway(viewer: PhotoSwipe, count: number) {
  if (viewer.currIndex < count - 1) viewer.next();
  else if (viewer.currIndex > 0) viewer.prev();
  else viewer.close();
}

/** Runs `away` once the open item is deleted, here or elsewhere. */
export function onDeleted(item: () => StoreMedia | undefined, away: () => void) {
  createEffect(lastDeleted, (id) => {
    if (id !== undefined && id === untrack(item)?.id) away();
  });
}
