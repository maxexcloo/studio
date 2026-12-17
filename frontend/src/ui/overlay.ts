import { useBack } from "../lib/back";
import { tapOut } from "./backdrop";

/**
 * What every overlay shares. While `back` holds, Back closes it (`lib/back.ts`); route-backed ones
 * leave that to their route. Returns its backdrop's tap-out, for those with a backdrop. Each plays
 * its exit through `lib/leave.ts`.
 */
export function useOverlay(back: () => boolean, close: () => void) {
  useBack(back, close);
  return tapOut(close);
}

/**
 * Spread on the `Dialog.Content` of an overlay whose backdrop already takes taps outside it. Kobalte
 * would otherwise set `pointer-events: none` on the body, an inherited style, so opening and closing
 * restyled and repainted the whole page beneath, stalling the overlay's first frame. Kobalte
 * reads the option but doesn't type it. Without that block Kobalte would dismiss every open layer
 * on a press outside, so the top one's backdrop alone takes it: one layer closes per tap.
 */
export const backdropped = {
  disableOutsidePointerEvents: false,
  onInteractOutside: (e: Event) => e.preventDefault(),
};

/** Focuses without scrolling anything to bring the element into view. */
export const focus = (el: HTMLElement | null | undefined) => el?.focus({ preventScroll: true });

/**
 * Kobalte's focus on opening, which would scroll: focus already inside, given in the frame Kobalte
 * waits, stays; otherwise `pick` chooses the target, by default the overlay itself, so opening
 * shows no focus ring and the phone keyboard stays closed.
 */
export const openFocus =
  (pick: (overlay: HTMLElement) => HTMLElement | null | undefined = (el) => el) =>
  (e: Event) => {
    e.preventDefault();
    const overlay = e.currentTarget as HTMLElement;
    if (!overlay.contains(document.activeElement)) focus(pick(overlay) ?? overlay);
  };
