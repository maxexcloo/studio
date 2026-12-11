import { For } from "solid-js";

import { Group, Row } from "../form";

const mac = navigator.platform.startsWith("Mac");
const GROUPS: [string, [string, string][]][] = [
  [
    "Studio",
    [
      ["?", "Keyboard Shortcuts"],
      ["1 – 4", "Chat, Images, Videos, Dream"],
      ["N", "Open Composer"],
      ["Esc", "Close Topmost Layer"],
    ],
  ],
  [
    "Gallery",
    [
      ["/ or Mod+F", "Search"],
      ["Mod+A", "Select All"],
      ["Delete", "Move Selection to Trash"],
      ["Shift+F10", "Item Menu"],
    ],
  ],
  [
    "Viewer",
    [
      ["← →", "Previous & Next"],
      ["F", "Like"],
      ["D", "Dislike"],
      ["E", "Edit"],
      ["U", "Upscale"],
      ["P", "Open in Composer"],
      ["R", "Run Again"],
      ["↑", "Details"],
      ["+ − 0", "Zoom"],
    ],
  ],
  [
    "Dream",
    [
      ["A", "Accept"],
      ["F", "Like"],
      ["X", "Dislike"],
      ["U", "Undo"],
      ["D", "Details"],
      ["C", "Media Alone"],
      ["1 – 4", "Pick Take"],
    ],
  ],
  [
    "Composer",
    [
      ["Mod+Enter", "Generate"],
      ["Esc", "Close Popup, Then Dock"],
    ],
  ],
  [
    "Compare",
    [
      ["1 – 9", "Pick Winner"],
      ["0", "No Winner"],
    ],
  ],
];
const Keys = (props: { keys: string }) => (
  <span class="flex gap-1">
    <For each={props.keys.replace("Mod", mac ? "⌘" : "Ctrl").split(" or ")}>
      {(k) => <kbd class="kbd">{k}</kbd>}
    </For>
  </span>
);

/** Keyboard Shortcuts: every surface's keys in one place; ? shows the current surface's. */
export default function Shortcuts() {
  return (
    <For each={GROUPS}>
      {([title, keys]) => (
        <Group title={title}>
          <For each={keys}>
            {([k, label]) => (
              <Row label={label}>
                <Keys keys={k} />
              </Row>
            )}
          </For>
        </Group>
      )}
    </For>
  );
}
