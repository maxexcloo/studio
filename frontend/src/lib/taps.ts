import { fastMotion, reducedMotion } from "../theme/motion";

/** How far a finger may move and still tap, about WebKit's own allowance. */
export const TAP_SLOP = 10;

/** Returns true when a tap on the same key follows the last one within `ms`. */
export function doubleTapper(ms = 300) {
  let last = 0,
    lastKey: unknown;
  return (key?: unknown) => {
    const now = performance.now(),
      double = now - last < ms && key === lastKey;
    last = double ? 0 : now;
    lastKey = key;
    return double;
  };
}

/** A star that pops at a point; DOM-only so nothing re-renders. */
export function burst(x: number, y: number, on: boolean) {
  if (reducedMotion.matches) return;
  const el = document.createElement("div");
  el.className = "pointer-events-none fixed z-(--layer-burst) -mt-8 -ml-8 size-16 text-star";
  el.style.cssText = `left:${x}px;top:${y}px;animation:burst ${fastMotion() ? 250 : 500}ms var(--ease-out) forwards`;
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.5"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/></svg>`;
  el.addEventListener("animationend", () => el.remove());
  document.body.append(el);
}

/** Scrolls to the top, smoothly unless motion is reduced. */
export const scrollTop = (el: HTMLElement | undefined) =>
  el?.scrollTo({ top: 0, behavior: reducedMotion.matches ? "instant" : "smooth" });
/**
 * A bar's tap-to-top, as on iOS: a tap on its empty space, outside any control. Found by where the
 * finger lifts rather than by a click: iOS sends no click to a non-interactive element, and when a
 * control scrolled beneath a sticky bar lies near the finger, Chromium's touch adjustment sends the
 * tap to the document with no click at all.
 */
export const tapToTop = (scroller: () => HTMLElement | undefined) => (el: HTMLElement) => {
  const taps = new AbortController();
  let start: { x: number; y: number } | undefined;
  const opts = { capture: true, passive: true, signal: taps.signal };
  addEventListener(
    "pointerdown",
    (e: PointerEvent) => {
      if (!el.isConnected) return taps.abort();
      start = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY } : undefined;
    },
    opts,
  );
  addEventListener(
    "pointerup",
    (e: PointerEvent) => {
      if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > TAP_SLOP) return;
      start = undefined;
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (hit && el.contains(hit) && !hit.closest("button, a, input, form, [role=radiogroup]"))
        scrollTop(scroller());
    },
    opts,
  );
};
