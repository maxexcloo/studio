import { type RefObject, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";

import type { Kind } from "./galleryState";
import type { GalleryRouteView } from "./viewerLink";

const tiles = "[data-gallery-view] [data-media-id]";

/**
 * Leaving the list for Runs, Comparisons or Review keeps its place: Back, or choosing the list's
 * view again, returns to the same entry with the tile that led the view where it was (or the same
 * scroll, without it), and the view menu focused. Results arriving meanwhile don't move it.
 */
export function useListReturn(
  route: GalleryRouteView | undefined,
  kind: Kind,
  viewButton: RefObject<HTMLButtonElement | null>,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const left = useRef<{
    key: string;
    kind: Kind;
    scroll: number;
    tile?: { id: string; top: number };
    view: string;
  } | null>(null);
  useLayoutEffect(() => {
    if (route) return;
    const place = left.current;
    left.current = null;
    if (place?.key !== location.key) return;
    // The grid lays out first.
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: place.scroll });
      const tile =
        place.tile && document.querySelector(`${tiles}[data-media-id="${place.tile.id}"]`);
      if (tile && place.tile) window.scrollBy(0, tile.getBoundingClientRect().top - place.tile.top);
      viewButton.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [route, location.key, viewButton]);
  return {
    /** Remembers the list's place as a route view opens over it. */
    leave: (view: string) => {
      if (route) return;
      // The first tile at the top of the view leads it, as for the grid's scroll anchor.
      const tile = [...document.querySelectorAll<HTMLElement>(tiles)]
        .map((each) => ({ id: each.dataset.mediaId!, top: each.getBoundingClientRect().top }))
        .filter(({ top }) => top >= 0)
        .sort((a, b) => a.top - b.top)[0];
      left.current = { key: location.key, kind, scroll: window.scrollY, tile, view };
    },
    /** Goes Back to the list when `view` is the one left; true when it did. */
    back: (view: string) => {
      const place = left.current;
      if (!route || place?.view !== view || place.kind !== kind) return false;
      void navigate(-1);
      return true;
    },
  };
}
