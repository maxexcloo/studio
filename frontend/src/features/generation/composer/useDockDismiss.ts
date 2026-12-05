import { useClickOutside } from "@mantine/hooks";
import { type FocusEvent, type KeyboardEvent, type RefObject, useRef } from "react";

import { closingPopup, layerAbove, popupLayer } from "../../../ui/popupClicks";

const composerLayers = `[role="dialog"], [data-composer-layer], ${popupLayer}`;

/**
 * How the desktop dock opens and closes from the keyboard and pointer: Enter in the collapsed
 * prompt expands it; Escape, a press outside it or focus leaving it (not into a layer above it)
 * leaves. Phones close only through the Generate sheet.
 */
export function useDockDismiss({
  dock,
  expand,
  leave,
  opened,
  phone,
}: {
  dock: RefObject<HTMLDivElement | null>;
  expand: () => void;
  leave: (restoreFocus?: boolean) => void;
  opened: boolean;
  phone: boolean;
}) {
  const tabbing = useRef(false);
  // A layer over the composer (a dialog, popup or picker) is not outside it, unless it is the
  // surface the composer sits in.
  const inLayer = (element: Element) => {
    const layer = element.closest(composerLayers);
    return Boolean(layer && !layer.contains(dock.current));
  };
  const ref = useClickOutside<HTMLDivElement>(
    (event) => {
      // A layer over the composer, such as Compare or a confirmation, takes the press itself.
      if (closingPopup() || inLayer(event.target as HTMLElement) || layerAbove(dock.current))
        return;
      leave(false);
      // The click that closes the composer does nothing else, such as opening what lies under it.
      const swallow = (click: Event) => {
        click.preventDefault();
        click.stopPropagation();
      };
      document.addEventListener("click", swallow, { capture: true, once: true });
      // A press that ends without a click (a scroll) leaves the next gesture its click.
      document.addEventListener(
        "pointerdown",
        () => document.removeEventListener("click", swallow, true),
        { capture: true, once: true },
      );
    },
    ["mousedown", "touchstart"],
    undefined,
    !phone && opened,
  );
  return {
    ref,
    handlers: {
      onBlurCapture(event: FocusEvent<HTMLElement>) {
        if (phone || !opened) return;
        const next = event.relatedTarget;
        const keyboardDeparture = tabbing.current;
        tabbing.current = false;
        if (next instanceof Element) {
          if (!event.currentTarget.contains(next) && !inLayer(next)) leave(false);
        } else if (keyboardDeparture) leave(false);
      },
      onKeyUp(event: KeyboardEvent<HTMLElement>) {
        if (event.key === "Tab") tabbing.current = false;
      },
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        tabbing.current = event.key === "Tab";
        const composing = event.nativeEvent.isComposing;
        if (
          !opened &&
          !event.defaultPrevented &&
          event.target instanceof HTMLTextAreaElement &&
          event.key === "Enter" &&
          !event.metaKey &&
          !event.ctrlKey &&
          !composing
        ) {
          event.preventDefault();
          expand();
          return;
        }
        if (
          !phone &&
          opened &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node) &&
          !(event.target as HTMLElement).closest('[role="combobox"][aria-expanded="true"]')
        ) {
          event.preventDefault();
          leave();
        }
      },
    },
  };
}
