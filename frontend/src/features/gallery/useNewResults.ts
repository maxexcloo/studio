import { useEffect, useRef, useState } from "react";

import type { GalleryEntry } from "./galleryData";

const gridTop = () => document.querySelector("[data-gallery-view]")?.getBoundingClientRect().top;

/**
 * Whether new results arrived above while the top of the grid was out of view, until it comes
 * back into view. The grid holds its place meanwhile (`useScrollAnchor`).
 */
export function useNewResults(entries: GalleryEntry[], scope: string) {
  const [arrived, setArrived] = useState(false);
  const firstKey = entries[0]?.key;
  const first = useRef({ key: firstKey, scope });
  useEffect(() => {
    const before = first.current;
    first.current = { key: firstKey, scope };
    const top = gridTop();
    if (
      before.scope === scope &&
      before.key &&
      before.key !== firstKey &&
      top !== undefined &&
      top < 0
    )
      setArrived(true);
  }, [firstKey, scope]);
  useEffect(() => {
    if (!arrived) return;
    const seen = () => (gridTop() ?? 0) >= 0 && setArrived(false);
    window.addEventListener("scroll", seen, { passive: true });
    return () => window.removeEventListener("scroll", seen);
  }, [arrived]);
  return arrived;
}
