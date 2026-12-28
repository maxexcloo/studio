import { GALLERY_KEYS, type Key, RATING_KEYS, registeredShortcuts, STUDIO_KEYS } from "./shortcuts";

const SIDES = "1 or 2 or 3 or 4 or 5 or 6 or 7 or 8 or 9";
/**
 * Every surface's keys and labels, by surface: each surface adds what a key does, and Settings
 * lists a surface's keys even while it isn't mounted. Studio's page keys follow its tabs.
 */
export const SHORTCUTS = {
  Studio: STUDIO_KEYS,
  Gallery: GALLERY_KEYS,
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
    approve: { keys: "a", label: "Approve a Still", needs: "storyboard" },
    skip: { keys: "s", label: "Skip" },
    like: { keys: RATING_KEYS.like, label: "Like" },
    dislike: { keys: RATING_KEYS.dislike, label: "Dislike" },
    redo: { keys: RATING_KEYS.dislike, label: "Redo a Still", needs: "storyboard" },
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

/** Every surface's shortcuts: a mounted surface's as registered, the rest from the table. */
export const allShortcuts = (): { name: string; list: Key[] }[] => [
  ...registeredShortcuts(),
  ...Object.entries(SHORTCUTS)
    .filter(([name]) => !registeredShortcuts().some((s) => s.name === name))
    .map(([name, keys]) => ({ name, list: Object.values(keys) })),
];
