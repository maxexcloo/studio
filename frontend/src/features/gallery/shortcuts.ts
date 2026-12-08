import type { Shortcut } from "../../ui/Shortcuts";

/** The keys the gallery viewer answers, as its shortcuts popover and Settings › Keyboard Shortcuts list them. */
export const viewerShortcuts: Shortcut[] = [
  { keys: [["←"], ["→"]], action: "Previous or Next" },
  { keys: [["C"]], action: "Media Alone" },
  { keys: [["↑"]], action: "Details" },
  { keys: [["F"]], action: "Like" },
  { keys: [["D"]], action: "Dislike" },
  { keys: [["E"]], action: "Edit" },
  { keys: [["U"]], action: "Upscale, or Show the Original" },
  { keys: [["P"]], action: "Open the Prompt in the Composer" },
  { keys: [["R"]], action: "Run Again" },
  { keys: [["Delete"]], action: "Delete" },
  { keys: [["+"], ["−"], ["0"]], action: "Zoom In, Out or Fit" },
  { keys: [["Esc"]], action: "Step Back" },
];

/** The keys a comparison's sides answer, in Dream and the viewer alike. */
export const sideShortcuts: Shortcut[] = [
  { keys: [["←"], ["→"]], action: "Previous or Next Side" },
  { keys: [["1–3"], ["Space"]], action: "Pick a Side" },
  { keys: [["Z"]], action: "One Side at a Time" },
];

/** The keys a comparison's page answers, as its shortcuts popover and Settings list them. */
export const compareShortcuts: Shortcut[] = [{ keys: [["1–9"], ["0"]], action: "Pick a Winner" }];
