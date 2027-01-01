import { useMe, usePreferences, useSavePreferences } from "../../../queries/account/settings";
import { Group } from "../../../ui/rows/group";
import { AccountRows } from "./default-rows";

/** Models: what this account's new work starts with, over Studio's in Administration › Models. */
export default function Models() {
  const me = useMe();
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  return (
    <>
      <Group>
        <AccountRows
          own
          uncensored={!!me.data?.access.features?.uncensoredModels}
          value={preferences.data ?? {}}
          onChange={(patch) => savePreferences.mutate(patch)}
        />
      </Group>
    </>
  );
}
