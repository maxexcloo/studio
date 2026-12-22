import { For } from "solid-js";

import { allShortcuts, SHORTCUTS } from "../../../lib/shortcuts";
import { sortedBy } from "../../../lib/sort";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { generateKeys, useEnterSends } from "../../composer/prompt-tools";
import { Keys } from "../../shell/shortcut-keys";

/** Keyboard Shortcuts: every surface's keys, A–Z; ? shows the surface in front. */
export default function Shortcuts() {
  const enter = useEnterSends();
  return (
    <For each={sortedBy(allShortcuts(), (scope) => scope.name)}>
      {(scope) => (
        <Group title={scope.name}>
          <For each={sortedBy(scope.list, (s) => s.label)}>
            {(s) => (
              <Row label={s.label}>
                <Keys keys={s === SHORTCUTS.Composer.generate ? generateKeys(enter()) : s.keys} />
              </Row>
            )}
          </For>
        </Group>
      )}
    </For>
  );
}
