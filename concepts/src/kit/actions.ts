// The one registry of action names and icons. Every button, menu item, toggle and gesture hint
// for an action takes its label and icon from here, so an action has one name everywhere and an
// icon has one meaning. Add an action here before using it; never relabel one locally.
import type { IconName } from "./Icon";
import type { MenuAction } from "./Menu";

type Action = { icon: IconName; label: string };

export const ACTIONS = {
  add: { icon: "plus", label: "Add" },
  animate: { icon: "animate", label: "Animate" },
  attach: { icon: "attach", label: "Attach" },
  back: { icon: "back", label: "Back" },
  bookmark: { icon: "bookmark", label: "Bookmark" },
  cancel: { icon: "stop", label: "Cancel" },
  close: { icon: "close", label: "Close" },
  compare: { icon: "compare", label: "Compare" },
  delete: { icon: "trash", label: "Delete" },
  details: { icon: "info", label: "Details" },
  dislike: { icon: "dislike", label: "Dislike" },
  download: { icon: "download", label: "Download" },
  edit: { icon: "edit", label: "Edit" },
  extend: { icon: "extend", label: "Extend" },
  enhance: { icon: "wand", label: "Enhance Prompt" },
  iterate: { icon: "imagine", label: "Iterate" },
  keep: { icon: "check", label: "Keep" },
  library: { icon: "library", label: "Library" },
  like: { icon: "like", label: "Like" },
  love: { icon: "heart", label: "Love" },
  madeFrom: { icon: "history", label: "Made From" },
  more: { icon: "more", label: "More" },
  mute: { icon: "muted", label: "Mute" },
  newChat: { icon: "plus", label: "New Chat" },
  next: { icon: "next", label: "Next" },
  open: { icon: "expand", label: "Open" },
  pass: { icon: "skip", label: "Pass" },
  pause: { icon: "pause", label: "Pause" },
  play: { icon: "play", label: "Play" },
  raiseLimit: { icon: "gauge", label: "Raise Limit" },
  remix: { icon: "remix", label: "Remix" },
  resume: { icon: "play", label: "Resume" },
  retry: { icon: "retry", label: "Retry" },
  search: { icon: "search", label: "Search" },
  send: { icon: "send", label: "Send" },
  skip: { icon: "skipAhead", label: "Skip" },
  settings: { icon: "settings", label: "Settings" },
  share: { icon: "share", label: "Share" },
  sound: { icon: "sound", label: "Sound" },
  tie: { icon: "tie", label: "Tie" },
  undo: { icon: "undo", label: "Undo" },
  upscale: { icon: "upscale", label: "Upscale" },
  vary: { icon: "vary", label: "Vary" },
} as const satisfies Record<string, Action>;

export type ActionId = keyof typeof ACTIONS;

/** Label and icon for an IconButton, IconToggle or Button (`icon`, `label`). */
export function actionProps(id: ActionId): Action {
  return ACTIONS[id];
}

/** A Menu entry for an action; `destructive` and `section` pass through. */
export function menuAction(
  id: ActionId,
  options: Pick<MenuAction, "destructive" | "section"> = {},
): MenuAction {
  return { ...options, icon: ACTIONS[id].icon, id, label: ACTIONS[id].label };
}
