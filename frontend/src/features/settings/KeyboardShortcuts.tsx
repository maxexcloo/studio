import { Stack } from "@mantine/core";

import { SettingGroup } from "../../ui/SettingRows";
import { type Shortcut, ShortcutList, mod } from "../../ui/Shortcuts";
import { dreamShortcuts } from "../dream/shortcuts";
import { sideShortcuts, viewerShortcuts } from "../gallery/shortcuts";

const groups: Record<string, Shortcut[]> = {
  Compare: [{ keys: [["1–9"], ["0"]], action: "Pick a Winner" }],
  Composer: [{ keys: [[mod, "Enter"]], action: "Generate" }],
  Dream: dreamShortcuts,
  Gallery: [{ keys: [["/"], [mod, "F"]], action: "Search" }],
  Viewer: [...viewerShortcuts, ...sideShortcuts],
};

export function KeyboardShortcuts() {
  return (
    <Stack gap="lg">
      {Object.entries(groups).map(([title, shortcuts]) => (
        <SettingGroup key={title} title={title}>
          <ShortcutList shortcuts={shortcuts} />
        </SettingGroup>
      ))}
    </Stack>
  );
}
