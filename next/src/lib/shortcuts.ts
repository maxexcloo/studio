import { createSignal, onCleanup } from "solid-js";

export type Shortcut = { keys: string; label: string; run: (e: KeyboardEvent) => void };
type Scope = { name: string; list: Shortcut[] };

const [scopes, setScopes] = createSignal<Scope[]>([], { ownedWrite: true });
/** The shortcuts the topmost surface answers, for the ? help sheet. */
export const activeShortcuts = () => scopes().at(-1);

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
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
    if (e.defaultPrevented || e.isComposing || typing(e.target) || scopes().at(-1) !== scope)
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
