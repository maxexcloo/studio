import { createSignal, onCleanup } from "solid-js";

import { touchOnly } from "./viewport";

type Scope = { name: string; list: Shortcut[] };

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
    exit: {
      keys: "Escape",
      label: "Exit Selection, or Fold the Open Run or Chat",
      without: ["chat", "Exit Selection, or Fold the Open Run"],
    },
    remove: { keys: "Delete or Backspace", label: "Delete Selected" },
  },
  Compare: {
    pick: { keys: SIDES, label: "Pick a Winner, or Clear It" },
    clear: { keys: RATING_KEYS.clear, label: "Clear Winner, in Grid" },
    zoomIn: { keys: "+ or =", label: "Zoom In, in Split" },
    zoomOut: { keys: "-", label: "Zoom Out, in Split" },
    fit: { keys: "0", label: "Fit, in Split" },
    back: { keys: "Escape", label: "Close" },
  },
  // Core, so its keys list while the Compare plugin is off.
  "Compare Upscale": {
    zoomIn: { keys: "+ or =", label: "Zoom In" },
    zoomOut: { keys: "-", label: "Zoom Out" },
    fit: { keys: "0", label: "Fit" },
  },
  Viewer: {
    previous: {
      keys: "ArrowLeft",
      label: "Previous, or the Side Before",
      without: ["compare", "Previous"],
    },
    next: {
      keys: "ArrowRight",
      label: "Next, or the Side After",
      without: ["compare", "Next"],
    },
    side: { keys: SIDES, label: "Pick a Side", needs: "compare" },
    sides: {
      keys: "z",
      label: "Show the Picked Side Alone, or All Sides",
      needs: "compare",
    },
    like: { keys: RATING_KEYS.like, label: "Like" },
    dislike: { keys: RATING_KEYS.dislike, label: "Dislike" },
    accept: { keys: "a", label: "Accept a Dream Discard", needs: "dream" },
    edit: { keys: "e", label: "Edit in Composer, or a Video's Edit Menu" },
    upscale: { keys: RATING_KEYS.upscale, label: "Show the Original or the Upscale, or Upscale" },
    again: { keys: "r", label: "Run Again" },
    composer: { keys: "p", label: "Recreate in Composer" },
    play: { keys: "k or  ", label: "Play or Pause" },
    back: { keys: "Shift+ArrowLeft", label: "Back 5 Seconds" }, // gitleaks:allow (not a secret)
    forward: { keys: "Shift+ArrowRight", label: "Forward 5 Seconds" },
    alone: { keys: "c", label: "Full Screen" },
    strip: { keys: "t", label: "Thumbnails" },
    details: { keys: RATING_KEYS.details, label: "Details" },
    remove: { keys: "Delete or Backspace", label: "Delete" },
    help: { keys: "?", label: "Keyboard Shortcuts" },
    zoomIn: { keys: "+ or =", label: "Zoom In" },
    zoomOut: { keys: "-", label: "Zoom Out" },
    fit: { keys: "0", label: "Cycle Fit, Fill & Actual Size" },
    close: { keys: "Escape", label: "Leave Full Screen, Close Details, Then the Viewer" },
  },
  Chat: {
    search: { keys: "Mod+k", label: "Search Chats" },
    newChat: { keys: "Mod+Shift+o", label: "New Chat" },
    copy: { keys: "Mod+Shift+c", label: "Copy the Last Reply" },
    stop: { keys: "Escape", label: "Stop the Reply, From an Empty Message Box" },
    edit: { keys: "ArrowUp", label: "Edit Your Last Message, From an Empty Message Box" },
    steer: { keys: "Alt+Enter", label: "Steer the Reply" },
    saveEdit: { keys: "Mod+Enter", label: "Save an Edited Message" },
    like: { keys: RATING_KEYS.like, label: "Like the Focused Result" },
    dislike: { keys: RATING_KEYS.dislike, label: "Dislike the Focused Result" },
  },
  Composer: {
    generate: { keys: "Mod+Enter", label: "Generate" },
    pin: { keys: "Mod+s", label: "Pin the Prompt in Recent" },
    recent: { keys: "ArrowUp", label: "Open Recent, From an Empty Prompt" },
    pinRecent: { keys: "Mod+s", label: "Pin or Unpin the Highlighted Recent Prompt" },
    forget: { keys: "Shift+Delete", label: "Forget the Highlighted Recent Prompt" },
  },
  "Mask Editor": {
    paint: { keys: "b", label: "Paint" },
    erase: { keys: "e", label: "Erase" },
    hand: { keys: "h", label: "Hand" },
    pan: { keys: " ", label: "Pan While Held" },
    smaller: { keys: "[", label: "Smaller Brush" },
    larger: { keys: "]", label: "Larger Brush" },
    reset: { keys: "0", label: "Reset View" },
    clear: { keys: "Delete", label: "Clear" },
    undo: { keys: "Mod+z", label: "Undo" },
    redo: { keys: "Mod+Shift+z or Mod+y", label: "Redo" },
  },
  Deck: {
    accept: { keys: "a", label: "Accept" },
    skip: { keys: "s", label: "Skip" },
    like: { keys: RATING_KEYS.like, label: "Like" },
    dislike: { keys: RATING_KEYS.dislike, label: "Dislike" },
    undo: { keys: RATING_KEYS.undo, label: "Undo" },
    upscale: { keys: RATING_KEYS.upscale, label: "Upscale" },
    alone: { keys: "c", label: "Full Screen" },
    details: { keys: RATING_KEYS.details, label: "Details" },
    previous: { keys: "ArrowLeft", label: "The Side Before" },
    next: { keys: "ArrowRight", label: "The Side After" },
    zoom: { keys: "+ or =", label: "Zoom In" },
    back: { keys: "Escape", label: "Leave Full Screen" },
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
 * Keys for one surface while it is mounted. The latest surface answers, then Studio's; keys never fire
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
    get list() {
      return typeof keys === "function" ? keys() : keys;
    },
  };
  setScopes((s) => [...s, scope]);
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
