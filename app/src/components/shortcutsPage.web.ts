// Settings › Keyboard Shortcuts: the keys the web app answers, by where they work.
import type { FormSection } from "@/ui/types";

import type { Page } from "./pages";

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

const GROUPS: [string, [string, string][]][] = [
  [
    "Composer",
    [
      ["Generate", `Enter or ${mod}Enter`],
      ["New Line", "Shift+Enter"],
      ["Close", "Esc"],
    ],
  ],
  [
    "Gallery",
    [
      ["Search", `/ or ${mod}F`],
      ["Select All", `${mod}A`],
      ["End Selection", "Esc"],
    ],
  ],
  [
    "Viewer",
    [
      ["Previous or Next", "← →"],
      ["Like", "F"],
      ["Dislike", "D"],
      ["Edit with Prompt", "E"],
      ["Prompt", "P"],
      ["More Like This", "R"],
      ["Delete", "Delete"],
      ["Zoom In or Out", "+ −"],
      ["Fit", "0"],
      ["Close", "Esc"],
    ],
  ],
  [
    "Dream",
    [
      ["Accept", "↑"],
      ["Pass", "↓"],
    ],
  ],
];

const sections: FormSection[] = GROUPS.map(([title, keys]) => ({
  fields: keys.map(([label, value]) => ({ id: label, kind: "value" as const, label, value })),
  id: title,
  title,
}));

export const shortcutsPages: Page[] = [
  { group: "Studio", icon: "options", id: "shortcuts", sections, title: "Keyboard Shortcuts" },
];
