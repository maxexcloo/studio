import { TAP_SLOP } from "../../lib/gestures/taps";
import { swallowClick } from "../layers/backdrop";

/**
 * Lets a menu's list scroll as a phone's own lists do. Kobalte holds the page still by cancelling
 * each touch move the list can't take, judged once from the first move, so a drag that starts
 * against either end is cancelled whole: WebKit never scrolls or sends pointercancel, and Kobalte
 * picks the row the finger lifts over. A list that scrolls takes its own moves instead, bouncing at
 * its ends without chaining to the page, and a press that moved, scrolled the list or stopped its momentum picks
 * nothing.
 */
export const scrollList = (el: HTMLElement) => {
  let x = 0,
    y = 0,
    top = 0,
    scrolled = 0,
    still = false;
  el.addEventListener("scroll", () => (scrolled = performance.now()), {
    capture: true,
    passive: true,
  });
  el.addEventListener(
    "touchmove",
    (e) => el.scrollHeight > el.clientHeight && e.stopPropagation(),
    { passive: true },
  );
  el.addEventListener(
    "pointerdown",
    (e) => {
      x = e.clientX;
      y = e.clientY;
      top = el.scrollTop;
      still = performance.now() - scrolled > 100;
    },
    { capture: true },
  );
  el.addEventListener(
    "pointerup",
    (e) => {
      if (e.pointerType === "mouse") return;
      const tap = Math.hypot(e.clientX - x, e.clientY - y) <= TAP_SLOP && el.scrollTop === top;
      if (still && tap) return;
      e.stopPropagation();
      swallowClick();
    },
    { capture: true },
  );
};

/** Where a menu taller than its room opens: at the row chosen, once it is placed. */
export const atChosen = (el: HTMLElement) =>
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const row = el.querySelector("[aria-checked=true]")?.getBoundingClientRect();
      if (!row) return;
      const { top, height } = el.getBoundingClientRect();
      el.scrollTop += row.top - top - (height - row.height) / 2;
    }),
  );
