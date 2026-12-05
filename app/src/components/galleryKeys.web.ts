// Gallery's keys on the web, as legacy had them: / or Mod+F searches, Mod+A selects everything
// loaded and Esc ends a selection. Keys typed into a field or a menu are left alone.
import { useEffect, useEffectEvent } from "react";

type Keys = { active: boolean; onEscape?: () => void; onSelectAll: () => void };

/** The open space's search field; the others are inert while they sit beside it in the pager. */
const searchField = () =>
  [...document.querySelectorAll<HTMLInputElement>('input[type="search"]')].find(
    (input) => !input.closest("[inert]"),
  );

export function useGalleryKeys({ active, onEscape, onSelectAll }: Keys) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.target instanceof HTMLElement && event.target.closest("input,textarea,[role=menu]"))
      return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (key === "/" || (mod && key === "f")) {
      const field = searchField();
      if (!field) return;
      event.preventDefault();
      field.focus();
    } else if (mod && key === "a") {
      event.preventDefault();
      onSelectAll();
    } else if (key === "escape" && onEscape) {
      event.preventDefault();
      onEscape();
    }
  });
  useEffect(() => {
    if (!active) return;
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [active]);
}
