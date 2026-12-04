import { useMantineTheme } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { MediaItem } from "../../../../shared/media";
import { easing } from "../../theme";
import { useMotionDuration } from "../../ui/Appearance";
import { usePhone, useSideways } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import type { GallerySelection } from "./useGallerySelection";

/** The point a zoom holds still: the tile under it and where on that tile it fell. */
interface ZoomAnchor {
  id: string;
  x: number;
  y: number;
  fraction: number;
  columns: number;
  scale: number;
}
// One gallery shows at a time, so a zoom from the toolbar or a gesture leaves its anchor here for
// the view that lays out the new columns.
let zoomAnchor: ZoomAnchor | null = null;

/** The tile under a viewport point, or the nearest one, as the anchor for a change of columns. */
function anchorAt(x: number, y: number, columns: number, scale: number): ZoomAnchor | null {
  let best: { tile: HTMLElement; rect: DOMRect; away: number } | null = null;
  for (const tile of document.querySelectorAll<HTMLElement>(
    "[data-gallery-view] [data-media-id]",
  )) {
    const rect = tile.getBoundingClientRect();
    const away = Math.hypot(
      Math.max(rect.left - x, 0, x - rect.right),
      Math.max(rect.top - y, 0, y - rect.bottom),
    );
    if (!best || away < best.away) best = { tile, rect, away };
  }
  if (!best) return null;
  const { rect } = best;
  const fraction = Math.min(Math.max((y - rect.top) / rect.height, 0), 1);
  const id = best.tile.dataset.mediaId!;
  return { id, x, y: rect.top + fraction * rect.height, fraction, columns, scale };
}

/**
 * The gallery uses two columns on phones, four on a phone held sideways, three or five
 * wider, until zoomed. Each account remembers its zoom, separately for each of these.
 */
export function useGalleryColumns(browser = "gallery") {
  const phone = usePhone();
  const sideways = useSideways();
  const { breakpoints } = useMantineTheme();
  const compact = useMediaQuery(`(max-width: ${breakpoints.lg})`, false, {
    getInitialValueInEffect: false,
  });
  const [saved, setSaved] = useRemembered<number | null>(
    sideways
      ? `${browser}-columns-sideways`
      : phone
        ? `${browser}-columns-phone`
        : `${browser}-columns`,
    null,
  );
  const [min, max] = sideways ? [2, 6] : phone ? [1, 4] : [2, 8];
  const columns = Math.min(
    Math.max(saved ?? (sideways ? 4 : phone ? 2 : compact ? 3 : 5), min),
    max,
  );
  /**
   * Changes the columns. A pinch or wheel holds the tile under its `point` in place; the toolbar's
   * slider and buttons pass none and keep the scroll position, so the toolbar stays where it is.
   */
  const zoomTo = useCallback(
    (next: number, point?: { x: number; y: number }) => {
      const target = Math.min(Math.max(next, min), max);
      if (target === columns) return;
      zoomAnchor = point ? anchorAt(point.x, point.y, target, columns / target) : null;
      setSaved(target);
    },
    [columns, min, max, setSaved],
  );
  return { columns, min, max, zoomTo };
}

/**
 * The grid uses one column count and the measured width of its host. Pinching on phones
 * and Ctrl/Cmd+scroll (a trackpad pinch included) on desktop step between column counts. After a
 * zoom, `anchor` puts the tile under the fingers or pointer back where it was: the view passes
 * where a tile now sits (`start` and `size`, in window scroll coordinates).
 */
export function useGalleryLayout() {
  const phone = usePhone();
  const { columns, zoomTo } = useGalleryColumns();
  const motionDuration = useMotionDuration();
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = host.current!;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const zoom = useRef({ columns, zoomTo });
  zoom.current = { columns, zoomTo };
  useEffect(() => {
    const element = host.current!;
    let wheel = 0;
    let wheelAt = 0;
    function onWheel(event: WheelEvent) {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      // A trackpad pinch sends many small deltas and a mouse wheel few large ones; each step takes
      // the same travel, and a pause starts afresh.
      if (event.timeStamp - wheelAt > 300) wheel = 0;
      wheelAt = event.timeStamp;
      wheel += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      if (Math.abs(wheel) < 60) return;
      const step = Math.sign(wheel);
      wheel = 0;
      zoom.current.zoomTo(zoom.current.columns + step, { x: event.clientX, y: event.clientY });
    }
    let pinch: number | null = null;
    const spread = (touches: TouchList) =>
      Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
    function stopPinch() {
      pinch = null;
      element.removeEventListener("touchmove", onTouchMove);
    }
    function onTouchStart(event: TouchEvent) {
      if (event.touches.length !== 2) {
        stopPinch();
        return;
      }
      pinch = spread(event.touches);
      // Keep ordinary one-finger scrolling on the browser's native path.
      element.addEventListener("touchmove", onTouchMove, { passive: false });
    }
    function onTouchMove(event: TouchEvent) {
      if (pinch === null || event.touches.length !== 2) return;
      event.preventDefault();
      const ratio = spread(event.touches) / pinch;
      if (ratio > 0.8 && ratio < 1.25) return;
      pinch = spread(event.touches);
      zoom.current.zoomTo(zoom.current.columns + (ratio > 1 ? -1 : 1), {
        x: (event.touches[0].clientX + event.touches[1].clientX) / 2,
        y: (event.touches[0].clientY + event.touches[1].clientY) / 2,
      });
    }
    function onTouchEnd(event: TouchEvent) {
      if (event.touches.length < 2) stopPinch();
    }
    // Safari pinches the page itself unless its gesture events are refused.
    const refuse = (event: Event) => event.preventDefault();
    const listeners = [
      ["wheel", onWheel, { passive: false }],
      ["touchstart", onTouchStart, { passive: true }],
      ["touchend", onTouchEnd, { passive: true }],
      ["touchcancel", stopPinch, { passive: true }],
      ["gesturestart", refuse, { passive: false }],
    ] as const;
    for (const [type, listener, options] of listeners)
      element.addEventListener(type, listener as EventListener, options);
    return () => {
      stopPinch();
      for (const [type, listener] of listeners)
        element.removeEventListener(type, listener as EventListener);
    };
  }, []);
  /**
   * Once the new columns are laid out, scrolls the anchored tile back under the point and scales
   * the grid into place around it.
   */
  const anchor = useCallback(
    (locate: (id: string) => { start: number; size: number } | undefined) => {
      const anchored = zoomAnchor;
      if (!anchored || anchored.columns !== columns || !host.current) return;
      zoomAnchor = null;
      const placed = locate(anchored.id);
      if (!placed) return;
      window.scrollTo({ top: placed.start + anchored.fraction * placed.size - anchored.y });
      if (!motionDuration) return;
      const rect = host.current.getBoundingClientRect();
      const transformOrigin = `${anchored.x - rect.left}px ${anchored.y - rect.top}px`;
      host.current.animate(
        [{ transform: `scale(${anchored.scale})`, transformOrigin }, { transformOrigin }],
        { duration: motionDuration, easing: easing.enter },
      );
    },
    [columns, motionDuration],
  );
  // Tiles sit tighter on phones, where every pixel goes to the media.
  const gap = phone ? 4 : 8;
  const cell = (width - gap * (columns - 1)) / columns;
  return { phone, columns, host, width, cell, gap, anchor };
}

/**
 * Keeps the gallery's scroll position on the tiles in view while tiles arrive or leave above them
 * (results landing, work queued): the first tile at or below the viewport's top stays where it was.
 * With the grid's top in view, new tiles appear above the existing ones. `places` are each tile's
 * top in grid coordinates; a new `key` (a zoom, a resize, a search) lays out afresh and holds nothing.
 */
export function useScrollAnchor(
  host: React.RefObject<HTMLDivElement | null>,
  places: Map<string, number> | null,
  key: string,
  leading = "",
) {
  const last = useRef<{
    places: Map<string, number>;
    key: string;
    leading: string;
    top: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (!host.current) return;
    const topOfGrid = host.current.getBoundingClientRect().top + window.scrollY;
    const before = last.current;
    last.current = places && { places, key, leading, top: topOfGrid };
    if (!places || !before || before.key !== key) return;
    const prepended = leading !== before.leading;
    // At the top, show new arrivals immediately, but hold position when paging back from a jump.
    const offset = window.scrollY - (prepended ? before.top : topOfGrid);
    if (offset <= 0 && !prepended) return;
    let anchor: string | undefined;
    let top = Infinity;
    for (const [id, place] of before.places)
      if (place >= offset && place < top && places.has(id)) [anchor, top] = [id, place];
    const moved =
      anchor === undefined
        ? 0
        : places.get(anchor)! - top + (prepended ? topOfGrid - before.top : 0);
    if (moved) window.scrollBy(0, moved);
  }, [places, key, host, leading]);
}

// A still press this long (ms) is a hold; moving further than this (px) is a scroll instead.
const holdDelay = 400;
const holdSlop = 10;

/**
 * Phone hold-to-select over any tile with `data-media-id`. With `onMenu`, holding a single tile
 * outside a selection, or with no selection, opens its menu instead. `held` marks the tile whose
 * release must not also open it. A second finger, movement or a scroll cancels the hold. The
 * release is watched on the window, so it still ends the hold after virtualisation has removed the
 * tile it began on; it then cancels the click and mouse events, so a menu the hold opened doesn't
 * take them as outside presses. The result stays the same object, so memoised tiles skip scroll renders.
 */
export function useHoldToSelect(
  items: MediaItem[],
  selection: GallerySelection | undefined,
  onMenu?: (id: string) => void,
) {
  const phone = usePhone();
  const held = useRef<string | null>(null);
  const latest = useRef({ phone, selection, items, onMenu });
  latest.current = { phone, selection, items, onMenu };
  const press = useRef<(() => void) | null>(null);
  useEffect(() => () => press.current?.(), []);
  const onTouchStart = useCallback((event: React.TouchEvent) => {
    press.current?.();
    held.current = null;
    const element = (event.target as Element).closest<HTMLElement>("[data-media-id]");
    if (event.touches.length !== 1 || !element || !latest.current.phone) return;
    const { clientX: x, clientY: y } = event.touches[0];
    let fired = false;
    const move = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch || Math.hypot(touch.clientX - x, touch.clientY - y) > holdSlop) stop();
    };
    const release = (event: TouchEvent) => {
      if (fired && event.cancelable) event.preventDefault();
      stop();
    };
    const listeners = [
      ["touchmove", move, { capture: true, passive: true }],
      ["touchend", release, { capture: true, passive: false }],
      ["touchcancel", () => stop(), { capture: true, passive: true }],
      ["scroll", () => stop(), { capture: true, passive: true }],
    ] as const;
    const hold = () => {
      const { selection, items, onMenu } = latest.current;
      if (onMenu && !selection?.selecting && !element.dataset.mediaGroup) {
        held.current = element.dataset.holdId ?? element.dataset.mediaId!;
        onMenu(held.current);
        return;
      }
      if (!selection) return;
      const ids = element.dataset.mediaGroup?.split(" ") || [element.dataset.mediaId];
      const group = items.filter((item) => ids.includes(item.id));
      if (!group.length) return;
      held.current = element.dataset.mediaId!;
      if (!selection.selecting) selection.start();
      selection.toggle(group);
    };
    const timer = window.setTimeout(() => {
      fired = true;
      // Until the finger lifts, the system's text selection takes nothing (MediaTile.module.css).
      document.documentElement.dataset.holding = "";
      hold();
    }, holdDelay);
    function stop() {
      window.clearTimeout(timer);
      delete document.documentElement.dataset.holding;
      for (const [type, listener, options] of listeners)
        window.removeEventListener(type, listener as EventListener, options);
      press.current = null;
    }
    for (const [type, listener, options] of listeners)
      window.addEventListener(type, listener as EventListener, options);
    press.current = stop;
  }, []);
  return useMemo(
    () => ({
      handlers: { onTouchStart },
      held,
      /** True, once, for the click that ends a hold on `id`. */
      consumeHold(id: string) {
        if (held.current !== id) return false;
        held.current = null;
        return true;
      },
    }),
    [onTouchStart],
  );
}
