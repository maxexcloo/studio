import { Show } from "solid-js";

import type { StoreWorkDefaults } from "../../../api/types.gen";
import { useSaveWorkDefaults } from "../../../queries/admin";
import { usePreferences, useSavePreferences, useStudioDefaults } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { DefaultRows } from "./default-rows";
import { Placed } from "./plugins";

/** Models: what this account's new work starts with, over Studio's in Administration › Studio Models. */
export default function Models() {
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  return (
    <Group>
      <DefaultRows
        account
        value={preferences.data ?? {}}
        onChange={(patch) => savePreferences.mutate(patch)}
      />
    </Group>
  );
}

/** Studio's model settings by what they serve. */
const GROUPS: Record<string, string> = {
  assistant: "Assistant",
  models: "Assistant",
  "plugins.dream": "Dream",
};

/** Administration › Studio Models: Studio's model settings, Generation's being what everyone's new work starts with until they choose their own. */
export function StudioModels() {
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const set = (patch: Partial<StoreWorkDefaults>) => save.mutate({ ...work.data!, ...patch });
  return (
    <>
      <Placed
        section="models"
        titled
        own={{
          Generation: () => (
            <Show when={work.data}>
              {(w) => (
                <Group title="Generation">
                  <DefaultRows value={w()} onChange={set} />
                </Group>
              )}
            </Show>
          ),
        }}
        groupOf={(key) => {
          const [block, plugin] = key.split(".");
          return GROUPS[block === "plugins" ? `plugins.${plugin}` : block] ?? "Other";
        }}
      />
    </>
  );
}
