import type { MenuAction } from "@/kit";

import type { Dream, Preview } from "./engine";
import type { SheetId } from "./Sheets";

const PREVIEWS: { id: Preview; label: string }[] = [
  { id: "learning", label: "Learning (First Run)" },
  { id: "exploring", label: "Exploring" },
  { id: "paused", label: "Paused" },
  { id: "quota", label: "Quota Reached" },
  { id: "failed", label: "Failed" },
  { id: "offline", label: "Offline" },
];

/** Dream's menu: settings, taste, undo, then a preview of every state. */
export const dreamMenu: MenuAction[] = [
  { icon: "settings", id: "settings", label: "Dream Settings" },
  { icon: "sparkle", id: "taste", label: "Learnt From You" },
  { id: "undo", label: "Undo Last Verdict" },
  ...PREVIEWS.map((preview, index) => ({
    id: preview.id,
    label: `Preview: ${preview.label}`,
    section: index === 0,
  })),
];

export function runDreamMenu(id: string, dream: Dream, openSheet: (sheet: SheetId) => void) {
  if (id === "settings" || id === "taste") openSheet(id);
  else if (id === "undo") dream.undo();
  else dream.preview(id as Preview);
}
