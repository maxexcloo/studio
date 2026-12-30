import { createMemo, createSignal, onCleanup, untrack } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { keys } from "../../../data/cache/queries";
import { queryClient } from "../../../queries/client/client";
import { cachedMedia, useItem } from "../../../queries/media/media";

/**
 * The open item as the cache holds it now, so verdicts show at once; the list is a snapshot taken
 * on open and holds only what the cache does not yet know. It is read from the cache directly:
 * a query's `data` waits while the next item's query fetches, which would keep the last item, its
 * verdict and its actions on screen. Observing the query still reads an item no cache holds.
 */
export function useLiveItem(id: () => number, list: () => StoreMedia[]) {
  useItem(id);
  const [changes, setChanges] = createSignal(0);
  let held: StoreMedia | undefined;
  onCleanup(
    queryClient.getQueryCache().subscribe((event) => {
      // Only an item's own queries and the gallery's lists hold it; the queue's and a chat's change often.
      const [head] = event.query.queryKey;
      if (head !== keys.items[0] && head !== keys.mediaLists[0]) return;
      if (
        event.type !== "removed" &&
        !(event.type === "updated" && event.action.type === "success")
      )
        return;
      if (cachedMedia(untrack(id)) !== held) setChanges((n) => n + 1);
    }),
  );
  return createMemo(() => {
    changes();
    held = cachedMedia(id());
    return held ?? list().find((m) => m.id === id());
  });
}
