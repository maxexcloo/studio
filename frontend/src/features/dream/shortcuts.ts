import { type Shortcut, mod } from "../../ui/Shortcuts";
import { sideShortcuts } from "../gallery/shortcuts";

const deckControls: Shortcut[] = [
  { keys: [["U"]], action: "Undo" },
  { keys: [["+"], ["−"], ["0"]], action: "Zoom In, Out or Fit" },
  { keys: [["C"]], action: "Media Alone" },
  { keys: [["D"]], action: "Details" },
  { keys: [["Esc"]], action: "Step Back" },
];

/** The keys for a single result or when rating the card together. */
export const dreamShortcuts: Shortcut[] = [
  { keys: [["X"]], action: "Pass" },
  { keys: [["F"]], action: "Like" },
  { keys: [["A"]], action: "Accept" },
  ...sideShortcuts,
  { keys: [[mod, "A"]], action: "Select All or None" },
  ...deckControls,
];

export const dreamMemberShortcuts: Shortcut[] = [
  { keys: [["X"], ["←"]], action: "Pass This Result" },
  { keys: [["F"], ["↑"]], action: "Like This Result" },
  { keys: [["A"], ["→"]], action: "Accept This Result" },
  { keys: [["1–9"]], action: "Show a Member" },
  ...deckControls,
];
