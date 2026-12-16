import { createSignal, onCleanup } from "solid-js";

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

type Key = { keys: string; label: string };
type Shortcut = Key & { run: (e: KeyboardEvent) => void };
const SIDES = "1 or 2 or 3 or 4 or 5 or 6 or 7 or 8 or 9";
/**
 * Every surface's keys and labels, by surface: each surface adds what a key does, and Settings
 * lists a surface's keys even while it isn't mounted. Studio's page keys follow its tabs.
 */
export const SHORTCUTS = {
  Studio: {
    help: { keys: "?", label: "Keyboard Shortcuts" },
    composer: { keys: "n", label: "Open Composer" },
  },
  Gallery: {
    search: { keys: "/ or Mod+f", label: "Search" },
    selectAll: { keys: "Mod+a", label: "Select All" },
    like: { keys: RATING_KEYS.like, label: "Like the Focused Item" },
    dislike: { keys: RATING_KEYS.dislike, label: "Dislike the Focused Item" },
    exit: { keys: "Escape", label: "Exit Selection" },
    remove: { keys: "Delete or Backspace", label: "Delete Selected" },
  },
  Compare: {
    pick: { keys: SIDES, label: "Pick a Side" },
    clear: { keys: RATING_KEYS.clear, label: "Clear Winner" },
    back: { keys: "Escape", label: "Back" },
  },
  Viewer: {
    previous: { keys: "ArrowLeft", label: "Previous, or the Side Before" },
    next: { keys: "ArrowRight", label: "Next, or the Side After" },
    side: { keys: SIDES, label: "Show a Side Alone" },
    sides: { keys: "z", label: "Show One Side, or All Sides" },
    like: { keys: RATING_KEYS.like, label: "Like" },
    dislike: { keys: RATING_KEYS.dislike, label: "Dislike" },
    edit: { keys: "e", label: "Edit" },
    upscale: { keys: RATING_KEYS.upscale, label: "Upscale, or Show the Upscale or Original" },
    again: { keys: "r", label: "Run Again" },
    composer: { keys: "p", label: "Open in Composer" },
    play: { keys: "k or  ", label: "Play or Pause" },
    alone: { keys: "c", label: "Media Alone" },
    strip: { keys: "t", label: "Thumbnails" },
    details: { keys: RATING_KEYS.details, label: "Details" },
    remove: { keys: "Delete", label: "Delete" },
    zoomIn: { keys: "+ or =", label: "Zoom In" },
    zoomOut: { keys: "-", label: "Zoom Out" },
    fit: { keys: "0", label: "Cycle Fit, Fill & Actual Size" },
    close: { keys: "Escape", label: "Show the Bars, Close Details, Then the Viewer" },
  },
  Deck: {
    accept: { keys: "a", label: "Accept" },
    skip: { keys: "s", label: "Skip" },
    like: { keys: RATING_KEYS.like, label: "Like" },
    dislike: { keys: RATING_KEYS.dislike, label: "Pass" },
    undo: { keys: RATING_KEYS.undo, label: "Undo" },
    upscale: { keys: RATING_KEYS.upscale, label: "Upscale" },
    alone: { keys: "c", label: "Media Alone" },
    details: { keys: RATING_KEYS.details, label: "Details" },
    back: { keys: "Escape", label: "Show Controls" },
  },
} satisfies Record<string, Record<string, Key>>;

const [scopes, setScopes] = createSignal<Scope[]>([], { ownedWrite: true });
/** Every mounted surface's shortcuts, Studio's own first. */
export const registeredShortcuts = () => scopes();
/** Every surface's shortcuts: a mounted surface's as registered, the rest from the table. */
export const allShortcuts = (): { name: string; list: Key[] }[] => [
  ...scopes(),
  ...Object.entries(SHORTCUTS)
    .filter(([name]) => !scopes().some((s) => s.name === name))
    .map(([name, keys]) => ({ name, list: Object.values(keys) })),
];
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
