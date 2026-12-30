import { createContext, createSignal, onCleanup, useContext } from "solid-js";

import { sortedBy } from "../lists/sort";
import { touchOnly } from "../screen/viewport";

/** `page` marks a page's own keys, which any screen or viewer over it comes before. */
type Scope = { name: string; list: Shortcut[]; page?: boolean };

/** The rating keys the viewer, gallery, decks and comparisons share. */
export const RATING_KEYS = {
  clear: "0",
  details: "ArrowUp",
  dislike: "d",
  like: "f",
  undo: "z",
  upscale: "u",
} as const;
const mac = navigator.platform.startsWith("Mac");
const NAMES: Record<string, string> = {
  " ": "Space",
  Alt: mac ? "⌥" : "Alt",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  Delete: "Del",
  Escape: "Esc",
  Mod: mac ? "⌘" : "Ctrl",
};
const parseKey = (k: string) => {
  if (k === "+") return { mods: [] as string[], key: "+" };
  if (k.endsWith("++")) return { mods: k.slice(0, -2).split("+"), key: "+" };
  const parts = k.split("+");
  return { mods: parts.slice(0, -1), key: parts.at(-1)! };
};
/** A key combination as its caps read, such as Ctrl+Enter. */
export const keyName = (key: string) => {
  const { mods, key: cap } = parseKey(key);
  return [...mods, cap]
    .map((part) => NAMES[part] ?? (part.length === 1 ? part.toUpperCase() : part))
    .join("+");
};
const first = (keys: string) => keyName(keys.split(/(?<=\S) or /)[0]!);
/** A control's name with the first of its shortcut's keys, for its tooltip; the name alone without a keyboard. */
export const withKeys = (label: string, keys?: string) =>
  keys && !touchOnly ? `${label} (${first(keys)})` : label;
/** A menu row's key hint, the first of its shortcut's keys, left off where there is no keyboard. */
export const keyHint = (keys: string) => (touchOnly ? undefined : first(keys));

export type Key = {
  keys: string;
  label: string;
  /** The plugin this key belongs to; hidden while it is off. */
  needs?: string;
  /** Shorter wording when a mentioned plugin is off (`[plugin, label]`). */
  without?: readonly [string, string];
};
/** A shortcut runs `run`, or with none is only listed, as a field handles it; `inFields` runs it while typing. */
type Shortcut = Key & { run?: (e: KeyboardEvent) => void; inFields?: boolean };
/** A surface's keys as they list: A–Z, but Studio's as registered, its pages in the top bar's order. */
export const listedKeys = <T extends Key>(surface: string, list: T[]) =>
  surface === "Studio" ? list : sortedBy(list, (s) => s.label);
/** Studio's own keys and the gallery's, which the first screen answers; `shortcut-keys.ts` has every surface's. */
export const STUDIO_KEYS = {
  help: { keys: "?", label: "Keyboard Shortcuts" },
  composer: { keys: "n", label: "Open Composer" },
} satisfies Record<string, Key>;
export const GALLERY_KEYS = {
  search: { keys: "/ or Mod+f", label: "Search" },
  selectAll: { keys: "Mod+a", label: "Select All" },
  like: { keys: RATING_KEYS.like, label: "Like the Focused Item" },
  dislike: { keys: RATING_KEYS.dislike, label: "Dislike the Focused Item" },
  exit: {
    keys: "Escape",
    label: "Exit Selection, or Fold the Open Run or Chat",
    without: ["chat", "Exit Selection, or Fold the Open Run"],
  },
  remove: { keys: "Delete or Backspace", label: "Delete Selected" },
} satisfies Record<string, Key>;

const [scopes, setScopes] = createSignal<Scope[]>([], { ownedWrite: true });
/** Set around the header's pages, so what mounts in them registers beneath what lies over them. */
export const InPage = createContext(false);
/**
 * Adds a surface's keys in front, but a page's behind every screen's: a link straight to a screen
 * opens it before the page beneath has loaded, which would otherwise take its keys.
 */
export function layered(scopes: Scope[], scope: Scope) {
  const over = scope.page ? scopes.findIndex((s) => !s.page && s.name !== "Studio") : -1;
  return over < 0 ? [...scopes, scope] : scopes.toSpliced(over, 0, scope);
}
/** Every mounted surface's shortcuts, Studio's own first. */
export const registeredShortcuts = () => scopes();
/** The shortcuts the topmost surface answers, for the ? help sheet. */
export const activeShortcuts = () => scopes().at(-1);

/** Whether a key goes to a field; a radio button keeps none, so arrows still page after a press. */
export const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  !t.matches("[type=radio]") &&
  (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
const LAYERS =
  '[role="dialog"]:not(.pswp, [data-screen]), [role="alertdialog"], [role="menu"], [role="listbox"]';
const ANY_LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** Whether `el` follows `frame` in the page: opened after it, so lying over it. */
const isAbove = (frame: Element, el: Node) =>
  !!(frame.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);

// An open sheet, popover, dialog or menu answers its own keys, Escape first, even once the button
// that held focus is gone; full screens and the viewer are surfaces that host shortcuts.
const layerOpen = () => !!document.querySelector(LAYERS);

/** A dialog, menu or list opened over `frame`, ignoring those playing their exit. */
const layerAbove = (frame: Element) =>
  [...document.querySelectorAll(ANY_LAYER)].some(
    (el) => !el.closest("[inert]") && isAbove(frame, el),
  );
export const matches = (e: KeyboardEvent, keys: string) =>
  keys.split(" or ").some((k) => {
    const { mods, key } = parseKey(k);
    return (
      (e.metaKey || e.ctrlKey) === mods.includes("Mod") &&
      e.altKey === mods.includes("Alt") &&
      // A symbol such as ? or + takes Shift to type on most layouts, so only letters and named keys check it.
      (/^[^a-z]$/i.test(key) || e.shiftKey === mods.includes("Shift")) &&
      e.key.toLowerCase() === key.toLowerCase()
    );
  });

// Studio's own keys work beside a page's, such as Gallery's or Chat's, but not under a full screen.
const fullScreen = () => !!document.querySelector(".pswp, [data-screen]");

/**
 * Keys for one surface while it is mounted. The latest surface answers, a page's only where nothing lies
 * over it, then Studio's; keys never fire
 * while composing, under an open dialog that isn't the surface's own or, unless `inFields`, while typing.
 * Pass `above` for an overlay opened over another dialog: it listens in capture phase, ignores fields
 * and dialogs beneath `frame`, and yields to anything opened above it.
 */
export function useShortcuts(
  name: string,
  keys: Shortcut[] | (() => Shortcut[]),
  options?: { above?: () => Element | undefined },
) {
  // A function's list follows what it reads, such as Studio's page keys following its tabs.
  const scope = {
    name,
    page: useContext(InPage),
    get list() {
      return typeof keys === "function" ? keys() : keys;
    },
  };
  setScopes((s) => layered(s, scope));
  const scoped = !!options?.above;
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    const frame = options?.above?.();
    if (scoped && !frame) return;
    // Space on a focused button or link activates it rather than triggering a surface shortcut.
    const onControl =
      e.key === " " &&
      e.target instanceof Element &&
      (!frame || isAbove(frame, e.target)) &&
      !!e.target.closest("button, a");
    const typing = isTyping(e.target) && (!frame || isAbove(frame, e.target as Node));
    const check = (s: Shortcut) =>
      !!s.run && matches(e, s.keys) && !onControl && (!!s.inFields || !typing);
    const hit = scope.list.find(check);
    // The document is searched only for a key this surface answers, never for each key typed.
    if (!hit || (frame ? layerAbove(frame) : layerOpen())) return;
    const front = scopes().at(-1)!;
    const owner =
      front.list.some(check) || fullScreen() ? front : scopes().findLast((x) => x.list.some(check));
    if (owner !== scope) return;
    e.preventDefault();
    if (frame) e.stopPropagation();
    hit.run!(e);
  };
  if (scoped) window.addEventListener("keydown", onKey, true);
  else document.addEventListener("keydown", onKey);
  onCleanup(() => {
    if (scoped) window.removeEventListener("keydown", onKey, true);
    else document.removeEventListener("keydown", onKey);
    setScopes((s) => s.filter((x) => x !== scope));
  });
}
