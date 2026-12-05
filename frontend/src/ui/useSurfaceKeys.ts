import { type RefObject, useEffectEvent, useId, useLayoutEffect } from "react";

import { layerAbove } from "./popupClicks";

const editor = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

type Keys = {
  enabled?: boolean;
  shortcuts?: { opened: boolean; setOpened: (opened: boolean) => void };
  onKey?: (event: KeyboardEvent) => void;
  onEscape?: (event: KeyboardEvent) => void;
  onSelectAll?: () => void;
  leaveText?: () => void;
  focus?: RefObject<HTMLElement | null>;
  /** A tooltip inside the viewer can otherwise take the first Escape. */
  captureEscape?: boolean;
};

/** Keys belong to the active surface, including when a disabled control has just lost focus. */
export function useSurfaceKeys(surface: RefObject<HTMLElement | null> | null, handlers: Keys) {
  const shortcutsId = useId();
  const respond = useEffectEvent((event: KeyboardEvent, capture: boolean) => {
    const owner = surface?.current ?? null;
    if (
      handlers.enabled === false ||
      (surface && !owner) ||
      owner?.closest("[inert]") ||
      event.defaultPrevented ||
      event.isComposing
    )
      return;

    const target = event.target instanceof Element ? event.target : null;
    const editing = target?.closest(editor);
    const escape = event.key === "Escape";
    if (capture !== Boolean(handlers.captureEscape && escape && !editing)) return;

    const shortcuts = event.key === "?" ? handlers.shortcuts : undefined;
    const ignoredLayer = shortcuts?.opened
      ? document.getElementById(`${shortcutsId}-dropdown`)
      : null;
    if (layerAbove(owner, event, { all: true, ignore: ignoredLayer })) return;

    if (editing) {
      if (escape && handlers.leaveText) {
        event.preventDefault();
        handlers.leaveText();
      }
      return;
    }
    if (!escape && target?.closest('video, [role="slider"], [role="menu"], [role="listbox"]'))
      return;
    if (event.altKey) return;
    if (event.metaKey || event.ctrlKey) {
      if (handlers.onSelectAll && event.key.toLowerCase() === "a" && !event.shiftKey) {
        event.preventDefault();
        handlers.onSelectAll();
      }
      return;
    }
    if (target === document.body) handlers.focus?.current?.focus({ preventScroll: true });
    if (escape) handlers.onEscape?.(event);
    else if (shortcuts) {
      event.preventDefault();
      if (!event.repeat) shortcuts.setOpened(!shortcuts.opened);
    } else handlers.onKey?.(event);
  });
  const captureEscape = handlers.captureEscape;
  useLayoutEffect(() => {
    const bubble = (event: KeyboardEvent) => respond(event, false);
    const capture = (event: KeyboardEvent) => respond(event, true);
    document.addEventListener("keydown", bubble);
    if (captureEscape) document.addEventListener("keydown", capture, true);
    return () => {
      document.removeEventListener("keydown", bubble);
      if (captureEscape) document.removeEventListener("keydown", capture, true);
    };
  }, [captureEscape]);
  return shortcutsId;
}
