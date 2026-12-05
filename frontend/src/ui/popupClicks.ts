import type { PopoverContextValue } from "@mantine/core";

import themeClasses from "../theme/surfaces.module.css";

// A click outside an open popup (popover, menu or dropdown, marked `data-popup` by the theme) only
// closes the topmost layer through its Mantine state owner. The press keeps focus where it is,
// and its release and click never reach what lies beneath. A popup's own trigger still toggles it.

/** Matches every popup dropdown, including kept-mounted hidden and closing ones. */
export const popupLayer = "[data-popup]";
const customScreen = "[data-full-screen-layer]";
let closing = false;
let managedPress = false;
const popups = new WeakMap<HTMLElement, PopoverContextValue>();

/** The dropdown keeps Mantine's state owner, including controlled menus and comboboxes. */
export const registerPopup = (root: HTMLElement, context: PopoverContextValue) => {
  popups.set(root, context);
  return () => {
    if (popups.get(root) === context) popups.delete(root);
  };
};
const dismiss = (context: PopoverContextValue) => {
  context.onClose?.();
  context.onDismiss?.();
};

/** Whether the current press is dismissing a popup, so outside-click handlers can ignore it. */
export const closingPopup = () => closing;

// Select keeps its dropdown mounted but hidden, and a closing layer fades towards opacity 0. A
// popover's trigger (Mantine gives it the dropdown's id less `-dropdown`) reports it collapsed a
// frame before the fade starts, and expanded while it still waits at opacity 0 to fade in, so the
// trigger decides where there is one. A dialog has no trigger: at opacity 0 it is closing once it
// has been seen open, and otherwise still waiting to fade in.
const seenOpen = new WeakSet<HTMLElement>();
const shown = (layer: HTMLElement) => {
  if (
    layer.hasAttribute("data-hidden") ||
    layer.classList.contains(themeClasses.closedLayer) ||
    !layer.getClientRects().length
  )
    return false;
  if (layer.hasAttribute("data-action-submenu")) {
    const parent = layer.parentElement?.closest<HTMLElement>(popupLayer);
    if (parent && !shown(parent)) return false;
  }
  const context = popups.get(layer);
  if (context) return context.opened;
  const expanded = document.getElementById(layer.id.replace(/-dropdown$/, ""))?.ariaExpanded;
  if (expanded) return expanded === "true";
  if (layer.style.opacity !== "0") seenOpen.add(layer);
  return layer.style.opacity !== "0" || !seenOpen.has(layer);
};
const openLayers = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      `${popupLayer}, .mantine-Modal-content, .mantine-Drawer-content, ${customScreen}`,
    ),
  ].filter(shown);

// The layers open as each key went down: a layer its own Escape closes still owns that Escape
// once it has closed, so handlers beneath that see it later leave it alone.
let pressed: { event: Event; layers: HTMLElement[] } | undefined;

/**
 * Whether an open popup, dialog or drawer is stacked over `owner` (over the page without one). A
 * press outside or Escape then belongs to that topmost layer, so `owner`'s own outside-click and
 * Escape handlers leave it alone. Layers portal to the end of the page as they open, so one above
 * `owner` follows it there, and the layer `owner` sits in does not count. A key handler passes its
 * event, and the layers open as that key went down decide: Escape belongs to any layer above, other
 * keys only to the one they were pressed in unless the handler is scoped to the whole surface.
 * Closing layers no longer receive the next key while they fade.
 */
export const layerAbove = (
  owner: Element | null = null,
  key?: KeyboardEvent | React.KeyboardEvent,
  { all = false, ignore = null }: { all?: boolean; ignore?: Element | null } = {},
) => {
  const event = key && "nativeEvent" in key ? key.nativeEvent : key;
  const target = key && !all && key.key !== "Escape" ? key.target : undefined;
  return (event && pressed?.event === event ? pressed.layers : openLayers()).some(
    (layer) =>
      layer !== ignore &&
      !layer.contains(owner) &&
      (target === undefined || layer.contains(target as Node | null)) &&
      (!owner || owner.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
};

/**
 * A Modal or Drawer `onClose` (give the dialog this `id`) that does nothing while another layer is
 * open over it: Mantine closes every open dialog on Escape, not only the topmost. React may already
 * have closed the layer above in an earlier listener for the same Escape, so the layers open as
 * that key went down decide.
 */
export const closeWhenTop = (id: string, close: () => void) => () => {
  const key = window.event instanceof KeyboardEvent ? window.event : undefined;
  if (!layerAbove(document.getElementById(`${id}-body`), key)) close();
};

const swipeSlop = 10;
let swiped: { id: number; x: number; y: number; moved: boolean } | null = null;

/** Installs the page-wide listeners; call once at startup. */
export function installPopupClicks() {
  window.addEventListener(
    "keydown",
    (event) => {
      const layers = openLayers();
      pressed = { event, layers };
      const top = layers.at(-1);
      const context = top && popups.get(top);
      const submenu = top?.hasAttribute("data-action-submenu");
      // Inside the dropdown, Mantine's native handler also returns focus synchronously.
      if (
        event.key === "Escape" &&
        !event.isComposing &&
        top &&
        // A chip popup handles Escape inside itself, and here once focus has left it, such as when
        // the row that held focus is gone.
        context &&
        (context.closeOnEscape || top.hasAttribute("data-chip-popup")) &&
        !top.hasAttribute("data-hover-card") && // a HoverCard dismisses itself on Escape
        (submenu || !top.contains(event.target as Node))
      ) {
        dismiss(context);
        if (submenu) document.getElementById(context.getTargetId())?.focus({ preventScroll: true });
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );

  window.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target as Element;
      // Sees dialogs before a press closes one, and excludes native popups as soon as they close.
      const layers = openLayers();
      managedPress = layers.some((layer) => popups.has(layer));
      if (target.closest(".mantine-Notification-root")) {
        closing = false;
        return;
      }
      const top = layers.at(-1);
      const context = top && popups.get(top);
      if (!top || !context) {
        closing = false;
        return;
      }
      // Comboboxes control a listbox inside the dropdown rather than the dropdown itself.
      const trigger =
        document.getElementById(context.getTargetId()) ||
        [...document.querySelectorAll<HTMLElement>('[aria-expanded="true"][aria-controls]')].find(
          (control) =>
            control
              .getAttribute("aria-controls")!
              .split(" ")
              .some((id) => {
                const list = document.getElementById(id);
                return list && top.contains(list);
              }),
        );
      const control =
        (trigger?.getAttribute("role") === "combobox" &&
          trigger.closest(".mantine-Input-wrapper")) ||
        trigger;
      closing =
        top.dataset.popupOutside !== "false" && !top.contains(target) && !control?.contains(target);
      if (
        closing &&
        event.pointerType !== "touch" &&
        top.hasAttribute("data-action-submenu") &&
        target.closest("[data-menu-dropdown]")?.contains(top)
      ) {
        // A parent menu command still acts on the press that closes its hovered submenu.
        dismiss(context);
        closing = false;
      }
      if (closing) {
        dismiss(context);
        // The same press must not arm a hold or another action beneath the popup.
        event.stopPropagation();
      }
    },
    true,
  );
  // A touch that travels within a popup is a scroll, never a choice. Safari still clicks after a
  // swipe that could not scroll (a list at its end, or one under a dialog's scroll lock).
  window.addEventListener(
    "pointerdown",
    (event) => {
      swiped =
        event.pointerType === "touch" && (event.target as Element).closest(popupLayer)
          ? { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
          : null;
    },
    true,
  );
  window.addEventListener(
    "pointermove",
    (event) => {
      if (
        swiped?.id === event.pointerId &&
        Math.hypot(event.clientX - swiped.x, event.clientY - swiped.y) > swipeSlop
      )
        swiped.moved = true;
    },
    true,
  );
  window.addEventListener(
    "pointercancel",
    () => {
      closing = false;
      if (swiped) swiped.moved = true;
    },
    true,
  );
  for (const name of ["mousedown", "touchstart"]) {
    window.addEventListener(
      name,
      (event) => {
        if (!closing) return;
        if (name === "mousedown") event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
  }
  // Let React and native controls handle presses inside the popup first. Mantine's independent
  // document listeners (the theme limits them to mousedown) must not then dismiss its parents,
  // including parents in other portals. Touchstart passes: a dialog's scroll lock measures each
  // touch drag from it, and without it cancels the drag, so lists in dialogs wouldn't scroll.
  document.addEventListener("mousedown", (event) => {
    if (managedPress) event.stopImmediatePropagation();
  });
  for (const name of ["pointerup", "mouseup", "touchend"]) {
    window.addEventListener(
      name,
      (event) => {
        if (closing) event.stopPropagation();
      },
      true,
    );
  }
  window.addEventListener(
    "click",
    (event) => {
      // Keyboard activation (detail 0) never follows a press.
      if (event.detail === 0) return;
      if (swiped?.moved) {
        swiped = null;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!closing) return;
      closing = false;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
}
