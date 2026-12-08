import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useEffectEvent } from "react";
import { queries } from "studio-web";

import type { GalleryListing } from "./useGalleryListing";

/**
 * The item the gallery's viewer shows: one opened from the list, or a linked one read on its own.
 * Nearing the last loaded item loads the next page, so stepping carries on.
 */
export function useViewedItem(itemId: number, listing: GalleryListing) {
  const listed = itemId ? listing.items.find((item) => item.id === itemId) : undefined;
  const linked = useQuery({ ...queries.item(itemId), enabled: Boolean(itemId && !listed) });
  const shown = listed ?? (itemId ? linked.data : undefined);
  // The viewer opens in a transition that moves the tile's media into it, and gives it back as it
  // closes, so its first frame already holds the picture; paging shows the next item at once.
  const opened = useDeferredValue(shown, undefined);
  const { older } = listing.list;
  const shownIndex = shown ? listing.items.indexOf(shown) : -1;
  const loadOlder = useEffectEvent(() => void older.fetchNextPage());
  useEffect(() => {
    if (
      shownIndex >= 0 &&
      listing.items.length - shownIndex <= 3 &&
      older.hasNextPage &&
      !older.isFetching
    )
      loadOlder();
  }, [shownIndex, listing.items.length, older.hasNextPage, older.isFetching]);
  return { opened, viewed: opened && (shown ?? opened) };
}
