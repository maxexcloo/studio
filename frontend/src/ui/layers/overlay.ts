import { createEffect } from "solid-js";

import { useBack, useDismiss } from "../../lib/history/back";
import { desktop } from "../../lib/screen/viewport";
import { tapOut } from "./backdrop";

const dialogs = new Set<() => void>();
/** Closes every open dialog and sheet, for a page that opens over whatever shows. */
export const closeDialogs = () => dialogs.forEach((close) => close());

/**
 * What every overlay shares. While `back` holds, Back closes it (`lib/history/back.ts`); route-backed ones
 * leave that to their route. A dialog or sheet is a `layer`, taking a history entry on desktop too,
 * so Back closes it alone; given `reopen`, it opens again when history returns to the page a link
 * inside it left. Returns its backdrop's tap-out, for those with a backdrop.
 */
export function useOverlay(
  back: () => boolean,
  close: () => void,
  options: { layer?: boolean; reopen?: () => void } = {},
) {
  if (options.layer) {
    useBack(back, close, undefined, options.reopen);
    createEffect(back, (on) => {
      if (!on) return;
      dialogs.add(close);
      return () => dialogs.delete(close);
    });
  } else useDismiss(back, close, options.reopen);
  return tapOut(close);
}

/**
 * Spread on the `Dialog.Content` of an overlay whose backdrop already takes taps outside it. Kobalte
 * would otherwise set `pointer-events: none` on the body, an inherited style, so opening and closing
 * restyled and repainted the whole page beneath, stalling the overlay's first frame. Kobalte
 * reads the option but doesn't type it.
 */
export const backdropped = { disableOutsidePointerEvents: false };

/**
 * `onInteractOutside` for a backdropped overlay's `Dialog.Content`, given its frame: without the pointer block, Kobalte would dismiss it
 * for a press on a layer opened above it, which Kobalte doesn't always stack; that press is the top
 * layer's alone. Nor does focus falling back to a dialog the overlay sits in, as when a list opened from
 * the overlay closes.
 */
export const topOnly =
  (frame: () => Element | undefined) => (e: CustomEvent<{ originalEvent: Event }>) => {
    const { target: at, type } = e.detail.originalEvent;
    const over =
      Node.DOCUMENT_POSITION_FOLLOWING | (type === "focusin" ? Node.DOCUMENT_POSITION_CONTAINS : 0);
    if (at instanceof Node && frame()!.compareDocumentPosition(at) & over) e.preventDefault();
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

// Whether the last press was a key, so an overlay closed by a tap or click returns no focus. The
// root's `data-keyed` says so to styles: browsers count the focus Kobalte gives a list's rows as
// keyboard focus even when a pointer opened the list. Escape leaves it be, so a row under the
// pointer isn't ringed as its list closes.
let keyed = false;
/** The button of the menu whose row the last press picked, which a dialog opening now came from. */
let menuButton: HTMLElement | undefined;
/** Notes a row picked, before it acts, so a dialog it opens gives focus back to its menu's `button`. */
export const pickedFrom = (button: HTMLElement | undefined) => (menuButton = button);
const press = (key: boolean) => (e: Event) => {
  keyed = key;
  menuButton = undefined;
  if ((e as KeyboardEvent).key !== "Escape")
    document.documentElement.toggleAttribute("data-keyed", key);
};
addEventListener("keydown", press(true), { capture: true, passive: true });
addEventListener("pointerdown", press(false), { capture: true, passive: true });

// A field to type words in. `:read-write` leaves out what can't be typed in: sliders, checkboxes,
// files, and disabled or read-only fields. A number box is a setting to adjust, not a place to start.
const TEXT =
  ":is(input, textarea):read-write:not([inputmode=numeric], [inputmode=decimal], .slider__output *)";
const CONTROL =
  "button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

const seen = (within: HTMLElement | undefined, selector: string) =>
  [...(within?.querySelectorAll<HTMLElement>(selector) ?? [])].find((el) => el.checkVisibility());

/** The field typing goes to as an overlay opens on desktop; none on phones, so the keyboard stays down. */
export const firstField = (overlay: HTMLElement) =>
  desktop() ? (seen(overlay, "[autofocus]") ?? seen(overlay, TEXT)) : undefined;

/**
 * What takes focus as a dialog or popup opens on desktop: after a key its first control, `body`'s
 * before those in a header, and after a click or tap only a text field, as browsers ring a button
 * focused by script even then.
 */
export const firstControl = (body?: () => HTMLElement | undefined) => (overlay: HTMLElement) =>
  desktop() && keyed
    ? (seen(overlay, "[autofocus]") ?? seen(body?.(), CONTROL) ?? seen(overlay, CONTROL))
    : firstField(overlay);

/** The menu button behind each dialog a menu's row opened, as the row itself is gone by its closing. */
const openers = new WeakMap<Element, HTMLElement>();
/** A ref for a dialog's content, noting the menu it was opened from as it is built. */
export const fromMenu = (dialog: HTMLElement) => {
  if (menuButton) openers.set(dialog, menuButton);
};

/**
 * Kobalte's focus on closing: back to the trigger after a key, and nowhere after a tap or click,
 * where WebKit would ring the refocused trigger, or show a tile's focus look, as if keyed to.
 */
export const closeFocus = (e: Event) => {
  const opener = openers.get(e.currentTarget as Element);
  if (keyed && !opener?.isConnected) return;
  e.preventDefault();
  if (keyed) focus(opener);
};
