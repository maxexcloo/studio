import { For } from "solid-js";

import { pluginList } from "../../../app/pages/plugins";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { type Key, listedKeys } from "../../../lib/keys/shortcuts";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { Group } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import { generateKeys, useEnterSends } from "../../composer/assistant/prompt-tools";
import { Keys } from "./shortcut-keys";

type Scope = { name: string; list: Key[] };

/** Surfaces' keys, each surface a group in the order given, its keys A–Z but for Studio's pages; Settings and the ? sheet list them alike. */
export function ShortcutGroups(props: { scopes: Scope[] }) {
  const enter = useEnterSends();
  const me = useMe();
  const generate = SHORTCUTS.Composer.generate;
  const rows = ({ name, list }: Scope) =>
    listedKeys(
      name,
      list
        .filter((s) => !s.needs || hasPlugin(me, s.needs))
        .map((s) => ({
          ...s,
          label: s.without && !hasPlugin(me, s.without[0]) ? s.without[1] : s.label,
        })),
    );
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
          <For each={rows(scope())} keyed={(s) => s.label}>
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
