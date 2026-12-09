import { For } from "solid-js";

import { Group, Row } from "../form";

const mac = navigator.platform.startsWith("Mac");
const GROUPS: [string, [string, string][]][] = [
  [
    "Studio",
    [
      ["?", "Keyboard Shortcuts"],
      ["1 – 4", "Chat, Images, Videos, Dream"],
      ["N", "Open the composer"],
      ["Esc", "Close the topmost layer"],
    ],
  ],
  [
    "Gallery",
    [
      ["/ or Mod+F", "Search"],
      ["Mod+A", "Select all"],
      ["Delete", "Move the selection to Trash"],
      ["Shift+F10", "Item menu"],
    ],
  ],
  [
    "Viewer",
    [
      ["← →", "Previous and next"],
      ["F", "Star"],
      ["D", "Hide"],
      ["E", "Edit"],
      ["U", "Upscale"],
      ["P", "Open in composer"],
      ["R", "Run again"],
      ["↑", "Details"],
      ["+ − 0", "Zoom"],
    ],
  ],
  [
    "Dream",
    [
      ["A", "Accept"],
      ["S", "Skip"],
      ["U", "Undo"],
      ["F D", "Star and hide"],
    ],
  ],
  [
    "Composer",
    [
      ["Mod+Enter", "Generate"],
      ["Esc", "Close the popup, then the dock"],
    ],
  ],
  [
    "Compare",
    [
      ["1 – 9", "Pick a winner"],
      ["0", "No winner"],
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
