// What Studio's pages and a browser's share as a finger swipes between them.

/** The screen's edges, where iOS's own swipe goes back and forward. */
export const EDGE = 24;
/** How much wider the tab indicator grows as a page is pulled past an end by its own width. */
const STRETCH = 0.4;

/** What takes a sideways touch itself. */
export const CONTROLS =
  "input, textarea, select, canvas, audio, video[controls], [contenteditable]";
/** What lies over the pages while open. */
export const OVERLAYS = ".pswp, .popover:not([data-closed]), [role=dialog]:not([inert], [inert] *)";

/** Checks ancestor touch-action and horizontal scrollers once a horizontal drag actually commits. */
export function freeScroll(target: Element, root: HTMLElement) {
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    // Such as Dream's title and bar, around the card that takes swipes itself.
    if (el.hasAttribute("data-page-swipe")) return true;
    const { overflowX, touchAction } = getComputedStyle(el);
    if (touchAction === "none" || touchAction === "pan-x") return false;
    if (/auto|scroll/.test(overflowX) && el.scrollWidth > el.clientWidth + 1) return false;
  }
  return true;
}

/** Draws the tab indicator at `tab`, stretched by how far `past` an end the page is pulled, in pages. */
export function pointIndicator(bar: HTMLElement, tab: number, past: number) {
  bar.style.transformOrigin = past < 0 ? "left" : "right";
  bar.style.transform = `translateX(${tab * 100}%) scaleX(${1 + STRETCH * Math.abs(past)})`;
}
