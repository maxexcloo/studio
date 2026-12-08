import { Stack, Switch } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { api, keys, queries } from "studio-web";
import type { StorePreferences } from "studio-web/types";

import { AppearanceSettings } from "../../ui/AppearanceMenu";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useSave } from "./useSave";

/** Settings › Appearance: the header menu's knobs, then how gallery tiles show, saved with the account. */
export function Appearance() {
  const preferences = useQuery(queries.preferences()).data;
  const save = useSave<StorePreferences, StorePreferences>({
    queryKey: keys.preferences,
    run: (body) => api.request("PATCH /api/preferences", { body }),
    apply: (data, patch) => ({ ...data, ...patch }),
  });
  return (
    <Stack gap="lg">
      <AppearanceSettings />
      <SettingGroup title="Gallery">
        <SettingRow
          label="Tile Captions"
          description="Show each tile's title and details on phones. Desktop shows them on hover."
        >
          <Switch
            aria-label="Tile Captions"
            checked={!!preferences?.tileCaptions}
            disabled={!preferences}
            onChange={(event) => save.mutate({ tileCaptions: event.currentTarget.checked })}
          />
        </SettingRow>
      </SettingGroup>
    </Stack>
  );
}
