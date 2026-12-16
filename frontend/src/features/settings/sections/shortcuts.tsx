import { For } from "solid-js";

import { registeredShortcuts } from "../../../lib/shortcuts";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Keys } from "../../shell/shortcut-keys";
import { byName } from "../form";

/** Keyboard Shortcuts: the keys each mounted surface registered, A–Z; ? shows the surface in front. */
export default function Shortcuts() {
  return (
    <For each={byName(registeredShortcuts(), (scope) => scope.name)}>
      {(scope) => (
        <Group title={scope.name}>
          <For each={byName(scope.list, (s) => s.label)}>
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
