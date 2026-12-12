import { For } from "solid-js";

import { registeredShortcuts } from "../../../lib/shortcuts";
import { Keys } from "../../shell/shortcut-keys";
import { Group, Row } from "../form";

/** Keyboard Shortcuts: the keys each mounted surface registered; ? shows the surface in front. */
export default function Shortcuts() {
  return (
    <For each={registeredShortcuts()}>
      {(scope) => (
        <Group title={scope.name}>
          <For each={scope.list}>
            {(s) => (
              <Row label={s.label}>
                <Keys keys={s.keys} />
              </Row>
            )}
          </For>
        </Group>
      )}
    </For>
  );
}
