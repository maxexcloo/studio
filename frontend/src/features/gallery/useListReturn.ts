import { type RefObject, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";

import type { Kind } from "./galleryState";
import type { GalleryRouteView } from "./viewerLink";

/**
 * Leaving the list for Runs, Comparisons or Review keeps its place: Back, or choosing the list's
 * view again, returns to the same entry at the same scroll, with the view menu focused.
 */
export function useListReturn(
  route: GalleryRouteView | undefined,
  kind: Kind,
  viewButton: RefObject<HTMLButtonElement | null>,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const left = useRef<{ key: string; kind: Kind; top: number; view: string } | null>(null);
  useLayoutEffect(() => {
    if (route) return;
    const place = left.current;
    left.current = null;
    if (place?.key !== location.key) return;
    // The grid lays out first.
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: place.top });
      viewButton.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [route, location.key, viewButton]);
  return {
    /** Remembers the list's place as a route view opens over it. */
    leave: (view: string) => {
      if (!route) left.current = { key: location.key, kind, top: window.scrollY, view };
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
