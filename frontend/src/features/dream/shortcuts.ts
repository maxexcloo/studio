/** The keys the Dream view answers, as its shortcuts popover and Settings › About list them. */
export const dreamShortcuts: { keys: string[][]; action: string }[] = [
  { keys: [["X"]], action: "Pass" },
  { keys: [["F"]], action: "Like" },
  { keys: [["A"]], action: "Accept" },
  { keys: [["U"]], action: "Undo" },
  { keys: [["←"], ["→"]], action: "Previous or Next Side" },
  { keys: [["1–3"], ["Space"]], action: "Pick a Side" },
  { keys: [["Z"]], action: "One Side at a Time" },
  { keys: [["+"], ["−"], ["0"]], action: "Zoom In, Out or Fit" },
  { keys: [["C"]], action: "Media Alone" },
  { keys: [["D"]], action: "Details" },
  { keys: [["Esc"]], action: "Step Back" },
];
