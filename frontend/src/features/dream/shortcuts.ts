import { type Shortcut, mod } from "../../ui/Shortcuts";
import { sideShortcuts } from "../gallery/shortcuts";

/** The keys the Dream view answers, as its shortcuts popover and Settings › Keyboard Shortcuts list them. */
export const dreamShortcuts: Shortcut[] = [
  { keys: [["X"]], action: "Pass" },
  { keys: [["F"]], action: "Like" },
  { keys: [["A"]], action: "Accept" },
  { keys: [["U"]], action: "Undo" },
  ...sideShortcuts,
  { keys: [[mod, "A"]], action: "Select All or None" },
  { keys: [["+"], ["−"], ["0"]], action: "Zoom In, Out or Fit" },
  { keys: [["C"]], action: "Media Alone" },
  { keys: [["D"]], action: "Details" },
  { keys: [["Esc"]], action: "Step Back" },
];
