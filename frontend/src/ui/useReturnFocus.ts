import { useEffect } from "react";

/** The control that opened `element`: a menu option leaves with its menu, so its menu's control. */
function openerOf(element: Element | null) {
  let opener = element;
  for (let menu = opener?.closest('[role="menu"]'); menu; menu = opener?.closest('[role="menu"]'))
    opener = document.getElementById(menu.getAttribute("aria-labelledby") || "");
  return opener instanceof HTMLElement && opener !== document.body ? opener : null;
}

/**
 * Returns focus to what opened a dialog as it closes, by `opened` turning false or by unmounting,
 * unless focus has moved on. Mantine returns focus only when `opened` changes, and to a menu's
 * option rather than the menu's control; dialogs using this turn Mantine's `returnFocus` off.
 */
export function useReturnFocus(opened = true) {
  useEffect(() => {
    if (!opened) return;
    const from = openerOf(document.activeElement);
    return () => {
      const atClose = document.activeElement;
      setTimeout(() => {
        const now = document.activeElement;
        if (!now || now === document.body || now === atClose) from?.focus({ preventScroll: true });
      }, 10);
    };
  }, [opened]);
}
