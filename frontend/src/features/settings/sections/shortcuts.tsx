import { For } from "solid-js";

import { allShortcuts, SHORTCUTS } from "../../../lib/shortcuts";
import { sortedBy } from "../../../lib/sort";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { generateKeys, useEnterSends } from "../../composer/prompt-tools";
import { Keys } from "../../shell/shortcut-keys";

/** The plugin a surface belongs to. */
const PLUGINS: Record<string, string> = { Chat: "chat", Compare: "compare", Deck: "dream" };

/** Keyboard Shortcuts: every surface's keys, A–Z; ? shows the surface in front. */
export default function Shortcuts() {
  const enter = useEnterSends();
  const me = useMe();
  // A plugin's surface lists only while the plugin runs.
  const scopes = () =>
    allShortcuts().filter(({ name }) => !PLUGINS[name] || hasPlugin(me, PLUGINS[name]));
  return (
    <For each={sortedBy(scopes(), (scope) => scope.name)}>
      {(scope) => (
        <Group title={scope.name}>
          <For
            each={sortedBy(
              // Accept is Dream's key in the viewer.
              scope.list.filter(
                (s) => s.label !== SHORTCUTS.Viewer.accept.label || hasPlugin(me, "dream"),
              ),
              (s) => s.label,
            )}
          >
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
