import { For } from "solid-js";

import { allShortcuts } from "../../../lib/shortcuts";
import { sortedBy } from "../../../lib/sort";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Keys } from "../../shell/shortcut-keys";

/** Keyboard Shortcuts: every surface's keys, A–Z; ? shows the surface in front. */
export default function Shortcuts() {
  return (
    <For each={sortedBy(allShortcuts(), (scope) => scope.name)}>
      {(scope) => (
        <Group title={scope.name}>
          <For each={sortedBy(scope.list, (s) => s.label)}>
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
