import { Stack } from "@mantine/core";

import { SettingGroup } from "../../ui/SettingRows";
import { type Shortcut, ShortcutList, mod } from "../../ui/Shortcuts";
import { deckShortcuts } from "../dream/shortcuts";
import { compareShortcuts, sideShortcuts, viewerShortcuts } from "../gallery/shortcuts";

const groups: Record<string, Shortcut[]> = {
  Compare: compareShortcuts,
  Composer: [{ keys: [[mod, "Enter"]], action: "Generate" }],
  Dream: deckShortcuts("Accept"),
  Gallery: [{ keys: [["/"], [mod, "F"]], action: "Search" }],
  "Gallery Review": deckShortcuts("Skip"),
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
