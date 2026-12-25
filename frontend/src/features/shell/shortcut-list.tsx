import { For } from "solid-js";

import { SHORTCUTS } from "../../lib/shortcuts";
import { sortedBy } from "../../lib/sort";
import { hasPlugin, useMe } from "../../queries/settings";
import { Group } from "../../ui/group";
import { Row } from "../../ui/row";
import { generateKeys, useEnterSends } from "../composer/prompt-tools";
import { pluginList } from "./plugins";
import { Keys } from "./shortcut-keys";

type Scope = { name: string; list: { keys: string; label: string }[] };

/** Surfaces' keys, each surface a group in the order given, its keys A–Z; Settings and the ? sheet list them alike. */
export function ShortcutGroups(props: { scopes: Scope[] }) {
  const enter = useEnterSends();
  const me = useMe();
  const generate = SHORTCUTS.Composer.generate;
  return (
    // A plugin's surface lists only while the plugin runs.
    <For
      each={props.scopes.filter((s) =>
        pluginList.every((p) => p.shortcuts !== s.name || hasPlugin(me, p.id)),
      )}
      keyed={(scope) => scope.name}
    >
      {(scope) => (
        <Group title={scope().name}>
          <For
            each={sortedBy(
              // Accept is Dream's key in the viewer.
              scope().list.filter(
                (s) =>
                  scope().name !== "Viewer" ||
                  s.label !== SHORTCUTS.Viewer.accept.label ||
                  hasPlugin(me, "dream"),
              ),
              (s) => s.label,
            )}
            keyed={(s) => s.label}
          >
            {(s) => (
              <Row label={s().label}>
                <Keys
                  keys={
                    scope().name === "Composer" && s().label === generate.label
                      ? generateKeys(enter())
                      : s().keys
                  }
                />
              </Row>
            )}
          </For>
        </Group>
      )}
    </For>
  );
}
