import type PhotoSwipe from "photoswipe";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { queryClient } from "../../queries/client";
import { cachedMedia, lastDeleted, useItem } from "../../queries/media";

/**
 * The open item as the cache holds it now, so verdicts show at once; the list is a snapshot taken
 * on open and holds only what the cache does not yet know. It is read from the cache directly:
 * a query's `data` waits while the next item's query fetches, which would keep the last item, its
 * verdict and its actions on screen. Observing the query still reads an item no cache holds.
 */
export function useLiveItem(id: () => number, list: () => StoreMedia[]) {
  useItem(id);
  const [changes, setChanges] = createSignal(0, { ownedWrite: true });
  onCleanup(
    queryClient.getQueryCache().subscribe((event) => {
      if ((event.type === "updated" && event.action.type === "success") || event.type === "removed")
        setChanges((n) => n + 1);
    }),
  );
  return createMemo(() => (changes(), cachedMedia(id()) ?? list().find((m) => m.id === id())));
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
