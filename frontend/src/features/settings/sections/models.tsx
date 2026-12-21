import { Show } from "solid-js";

import type { StoreWorkDefaults } from "../../../api/types.gen";
import { useSaveWorkDefaults } from "../../../queries/admin";
import {
  isAdmin,
  useMe,
  usePreferences,
  useSavePreferences,
  useStudioDefaults,
} from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Placed } from "./configuration";
import { ModelRows } from "./default-rows";

const ADMIN = "For everyone; only administrators see this.";
/** Studio's model settings by what they serve. */
const GROUPS: Record<string, string> = {
  assistant: "Assistant",
  models: "Assistant",
  "plugins.cloud": "Fallbacks",
  "plugins.dream": "Dream",
};

/** Models: every default model choice, this account's first, then Studio's for administrators. */
export default function Models() {
  const me = useMe();
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  return (
    <>
      <Group title="Generation" hint="New work starts with these.">
        <ModelRows
          account
          value={preferences.data ?? {}}
          onChange={(patch) => savePreferences.mutate(patch)}
        />
      </Group>
      <Show when={isAdmin(me)}>
        <Show when={work.data}>
          {(w) => (
            <Group title="Studio Generation" hint={`Until people choose their own. ${ADMIN}`}>
              <ModelRows
                value={w()}
                onChange={(patch) =>
                  save.mutate({ ...w(), ...(patch as Partial<StoreWorkDefaults>) })
                }
              />
            </Group>
          )}
        </Show>
        <Placed
          section="models"
          titled
          hint={ADMIN}
          groupOf={(key) => {
            const [block, plugin] = key.split(".");
            return GROUPS[block === "plugins" ? `plugins.${plugin}` : block] ?? "Other";
          }}
        />
      </Show>
    </>
  );
}
