import type { KeyboardEvent, MouseEvent } from "react";

const controls =
  "a, button, input, label, select, textarea, [role=button], [role=checkbox], [role=menuitem]";

/**
 * Props that let a whole selectable record (a table row, card or list item) toggle its selection:
 * a click or tap anywhere on it, or Space or Enter while it has focus. Links, buttons, fields and
 * menus inside it, and popups portalled from it, keep their own behaviour.
 */
export function selectable(selected: boolean, toggle: () => void, disabled = false) {
  return {
    // Inline, replacing the glass background the theme gives its surfaces inline.
    style: {
      ...(selected && { background: "var(--mantine-primary-color-light)" }),
      cursor: disabled ? undefined : "pointer",
    },
    ...(!disabled && {
      tabIndex: 0,
      onClick: (event: MouseEvent<HTMLElement>) => {
        const control = (event.target as Element).closest(controls);
        if (
          event.defaultPrevented ||
          !event.currentTarget.contains(event.target as Node) ||
          (control && event.currentTarget.contains(control))
        )
          return;
        toggle();
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget || (event.key !== " " && event.key !== "Enter"))
          return;
        event.preventDefault();
        toggle();
      },
    }),
  };
}
