import { type Shortcut, mod } from "../../ui/Shortcuts";
import { sideShortcuts } from "../gallery/shortcuts";

/**
 * The keys Dream's deck answers, as its shortcuts popover and Settings › Keyboard Shortcuts list
 * them; Gallery Review's deck answers S for Skip where Dream answers A for Accept.
 */
export const deckShortcuts = (keep: "Accept" | "Skip"): Shortcut[] => [
  { keys: [["D"]], action: "Dislike" },
  { keys: [["F"]], action: "Like" },
  { keys: [[keep[0]!]], action: keep },
  { keys: [["U"]], action: "Undo" },
  ...sideShortcuts,
  { keys: [[mod, "A"]], action: "Select All or None" },
  { keys: [["+"], ["−"], ["0"]], action: "Zoom In, Out or Fit" },
  { keys: [["C"]], action: "Media Alone" },
  { keys: [["↑"]], action: "Details" },
  { keys: [["Esc"]], action: "Step Back" },
];
