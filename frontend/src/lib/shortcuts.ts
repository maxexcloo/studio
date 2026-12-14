import { createSignal, onCleanup } from "solid-js";

type Shortcut = { keys: string; label: string; run: (e: KeyboardEvent) => void };
export type Scope = { name: string; list: Shortcut[] };

/** The rating keys the viewer, gallery, decks and comparisons share. */
export const RATING_KEYS = {
  clear: "0",
  details: "ArrowUp",
  dislike: "d",
  like: "f",
  undo: "z",
  upscale: "u",
} as const;

const [scopes, setScopes] = createSignal<Scope[]>([], { ownedWrite: true });
/** Every mounted surface's shortcuts, Studio's own first. */
export const registeredShortcuts = () => scopes();
/** The shortcuts the topmost surface answers, for the ? help sheet. */
export const activeShortcuts = () => scopes().at(-1);

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
// An open sheet, popover, dialog or menu answers its own keys, Escape first, even once the button
// that held focus is gone; full screens and the viewer are surfaces that host shortcuts.
const layerOpen = () =>
  !!document.querySelector(
    '[role="dialog"]:not(.pswp, [data-screen]), [role="alertdialog"], [role="menu"], [role="listbox"]',
  );
const matches = (e: KeyboardEvent, keys: string) =>
  keys.split(" or ").some((k) => {
    const parts = k.split("+"),
      key = parts.at(-1)!;
    return (
      (e.metaKey || e.ctrlKey) === parts.includes("Mod") &&
      e.shiftKey === parts.includes("Shift") &&
      e.key.toLowerCase() === key.toLowerCase()
    );
  });

/**
 * Keys for one surface while it is mounted. The latest surface answers first; keys never fire
 * while typing, composing or under an open dialog that isn't the surface's own.
 */
export function useShortcuts(name: string, list: Shortcut[]) {
  const scope = { name, list };
  setScopes((s) => [...s, scope]);
  const onKey = (e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      typing(e.target) ||
      layerOpen() ||
      scopes().at(-1) !== scope
    )
      return;
    const hit = list.find((s) => matches(e, s.keys));
    if (hit) {
      e.preventDefault();
      hit.run(e);
    }
  };
  document.addEventListener("keydown", onKey);
  onCleanup(() => {
    document.removeEventListener("keydown", onKey);
    setScopes((s) => s.filter((x) => x !== scope));
  });
}
