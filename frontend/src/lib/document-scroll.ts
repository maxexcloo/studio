/**
 * On a phone a view can make the document its scroller, so iOS's status-bar tap, momentum and
 * rubber-banding are the browser's own. The contract:
 * - The view calls `scrollWithWindow(mode, key)` while it shows on a phone and runs the cleanup it
 *   returns when it hides. The latest caller owns the window; `data-scroll` on the root names its
 *   mode (`theme/overrides.css`), which unlocks html and body:
 *   - `layer`: a Layer flows in the document with its header sticky, the app beneath hidden.
 *   - `page`: a header page flows in the document beneath the fixed top bar, the composer dock
 *     fixed over it and kept above the keyboard; the other pages stay out of the flow.
 * - `ownsWindow(key)` tells a view whether it still owns the window, so it stops following the
 *   window's scroll while a later owner, such as a layer, has taken it.
 * - Its content is in normal flow; an element with the `pane` utility stops scrolling on its own
 *   then, so the same markup serves desktop's panes. A page pads its own bottom for the dock.
 * - It reads and sets its position through the window (`scrollY`, `scrollTo`, the window's `scroll`
 *   event), or `documentScroller()` where an element is wanted, such as a page's entry in
 *   `scrollers` for tap-to-top.
 * - Each key's place is kept as the window scrolls and restored a frame after the key owns the
 *   window again, as after a tab switch or a closed layer; a view whose content arrives later
 *   restores again itself.
 */
import { createSignal } from "solid-js";

type Owner = { mode: "layer" | "page"; key: string };

// Studio keeps and restores the window's places itself; the browser's own restore on Back would land
// after them, such as after the viewer's close has revealed the tile it ended on.
history.scrollRestoration = "manual";

const owners: Owner[] = [];
const [owner, setOwner] = createSignal<string | undefined>(undefined, { ownedWrite: true });

/** Whether the view `key` owns the window now, beneath no later owner such as a layer. */
export const ownsWindow = (key: string) => owner() === key;
const places = new Map<string, number>();
let restoring = 0,
  jumping = false;

/** Whether window scroll is currently being restored programmatically (not a user scroll). */
export const programmaticScroll = () => restoring !== 0 || jumping;

/** The element whose scroll is the window's. */
export const documentScroller = () => document.scrollingElement as HTMLElement;

addEventListener(
  "scroll",
  () => {
    const top = owners.at(-1);
    if (top && !restoring && !jumping) places.set(top.key, scrollY);
  },
  { passive: true },
);

/** Where the view `key` was left, if it has scrolled with the window. */
export const placeOf = (key: string) => places.get(key);

/** A scroller's offset; the window's, while it goes back to its owner's place, is that place. */
export const offsetOf = (el: HTMLElement) =>
  restoring && el === documentScroller()
    ? (places.get(owners.at(-1)?.key ?? "") ?? 0)
    : el.scrollTop;

/**
 * Moves a scroller by `by`; the window, while it goes back to its owner's place, by moving that. The
 * place is kept at once, as the view can give up the window before the scroll's event.
 */
export function moveBy(el: HTMLElement, by: number) {
  const top = offsetOf(el) + by,
    owner = owners.at(-1);
  if (!restoring || el !== documentScroller()) el.scrollTop = top;
  if (owner && el === documentScroller()) places.set(owner.key, top);
}

/** Sets where the view `key` opens, as when a swipe has already shown it there. */
export const keepPlace = (key: string, top: number) => void places.set(key, top);

/**
 * A moved element holds its fixed parts (a page's dock and what sits over its pane) itself, so for a
 * drag they shift down by `top` and up by `bottom` to stay where they were. Returns the undo.
 */
export function holdFixed(el: HTMLElement, top: number, bottom: number) {
  if (document.documentElement.dataset.scroll !== "page") return () => {};
  const over = [...el.querySelectorAll<HTMLElement>(".over-pane")],
    docks = [...el.querySelectorAll<HTMLElement>(".composer-dock:not([data-anchored])")];
  for (const o of over) o.style.marginTop = `calc(var(--shell-top) + ${top}px)`;
  for (const d of docks) d.style.marginBottom = `${bottom}px`;
  return () => {
    for (const o of over) o.style.marginTop = "";
    for (const d of docks) d.style.marginBottom = "";
  };
}

/** Puts the window where its owner was left. */
function restore() {
  restoring = 0;
  const top = owners.at(-1);
  // With no owner, back where iOS's status-bar tap parks it (lib/status-tap-ios.ts), else the top.
  const parked = "statusTap" in document.documentElement.dataset ? 1 : 0;
  jumping = true;
  scrollTo(0, top ? (places.get(top.key) ?? 0) : parked);
  requestAnimationFrame(() => (jumping = false));
}

/** Restores a new owner's place at once rather than next frame, so a swipe hands over unseen. */
export function restoreNow() {
  if (!restoring) return;
  cancelAnimationFrame(restoring);
  restore();
}

function settle() {
  const root = document.documentElement;
  const top = owners.at(-1);
  setOwner(top?.key);
  if (top) root.dataset.scroll = top.mode;
  else delete root.dataset.scroll;
  // The layout change clamps the scroll first, which mustn't count as the new owner's place.
  cancelAnimationFrame(restoring);
  restoring = requestAnimationFrame(restore);
}

/** Makes the document the scroller of the view `key`; returns the cleanup that hands it back. */
export function scrollWithWindow(mode: Owner["mode"], key: string) {
  const owner = { mode, key };
  owners.push(owner);
  settle();
  return () => {
    owners.splice(owners.indexOf(owner), 1);
    settle();
  };
}
