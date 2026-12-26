import { motionScale, reducedMotion } from "../theme/motion";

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
  // Bright, as it lies over a picture in either theme.
  el.dataset.theme = "dark";
  el.className = "pointer-events-none fixed z-(--layer-burst) -mt-8 -ml-8 size-16 text-star";
  el.style.cssText = `left:${x}px;top:${y}px;animation:burst ${500 * motionScale()}ms var(--ease-out) forwards`;
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.5"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/></svg>`;
  el.addEventListener("animationend", () => el.remove());
  document.body.append(el);
}

const tops = new WeakMap<HTMLElement, number>();
/** Whether `el` is mid-way through a smooth scroll back to its top. */
export const goingTop = (el: HTMLElement) => (tops.get(el) ?? 0) > performance.now();
/** Scrolls to the top, smoothly unless motion is reduced. */
export const scrollTop = (el: HTMLElement | undefined) => {
  if (!el) return;
  if (!reducedMotion.matches) tops.set(el, performance.now() + 800);
  el.scrollTo({ top: 0, behavior: reducedMotion.matches ? "instant" : "smooth" });
};
/**
 * A bar's tap-to-top, as on iOS: a tap on its empty space, outside any control. Found by where the
 * finger lifts rather than by a click: iOS sends no click to a non-interactive element, and when a
 * control scrolled beneath a sticky bar lies near the finger, Chromium's touch adjustment sends the
 * tap to the document with no click at all. Where a control lies near the finger in the bar itself,
 * touch adjustment clicks it instead; that click is dropped, as the tap is the bar's.
 */
export const tapToTop = (scroller: () => HTMLElement | undefined) => (el: HTMLElement) => {
  const taps = new AbortController();
  let start: { x: number; y: number } | undefined,
    // When a tap last scrolled, until the next press.
    scrolled = -Infinity;
  const opts = { capture: true, passive: true, signal: taps.signal };
  addEventListener(
    "pointerdown",
    (e: PointerEvent) => {
      if (!el.isConnected) return taps.abort();
      scrolled = -Infinity;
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
      if (hit && el.contains(hit) && !hit.closest(CONTROLS)) {
        scrolled = e.timeStamp;
        scrollTop(scroller());
      }
    },
    opts,
  );
  addEventListener(
    "click",
    (e) => {
      if (e.timeStamp - scrolled > 500) return;
      scrolled = -Infinity;
      if (!(e.target as Element).closest(CONTROLS)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true, signal: taps.signal },
  );
};
const CONTROLS = "button, a, input, form, [role=radiogroup]";
