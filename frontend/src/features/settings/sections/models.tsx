import { Show } from "solid-js";

import type { StoreWorkDefaults } from "../../../api/types.gen";
import { useSaveWorkDefaults } from "../../../queries/admin";
import { usePreferences, useSavePreferences, useStudioDefaults } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { DefaultRows } from "./default-rows";
import { Placed } from "./plugins";

/** Models: what this account's new work starts with, over Studio's in Administration › Generation. */
export default function Models() {
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  return (
    <Group title="New Work">
      <DefaultRows
        account
        value={preferences.data ?? {}}
        onChange={(patch) => savePreferences.mutate(patch)}
      />
    </Group>
  );
}

/** Administration › Assistant: the text and vision models that write and look for Studio itself. */
export function Assistant() {
  return <Placed section="assistant" groupOf={() => "Models"} />;
}

/** Administration › Dream: how Dream makes cards for everyone, while it runs. */
export function StudioDream() {
  return <Placed section="dream" />;
}

/** Administration › Generation: what everyone's new work starts with until they choose their own, then how Studio runs, retries and pauses it. */
export function Generation() {
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const set = (patch: Partial<StoreWorkDefaults>) => save.mutate({ ...work.data!, ...patch });
  return (
    <Placed
      section="generation"
      groupOf={() => "Activity"}
      own={{
        "New Work": () => (
          <Show when={work.data}>
            {(w) => (
              <Group title="New Work">
                <DefaultRows value={w()} onChange={set} />
              </Group>
            )}
          </Show>
        ),
      }}
    />
  );
}
