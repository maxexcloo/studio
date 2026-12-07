import { Stack, Switch } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { api, keys, queries } from "studio-web";
import type { StorePreferences, StudioResponse } from "studio-web/types";

import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useAccount } from "../auth/AccountGate";
import { useKeepRecent } from "../generation/composer/recentData";
import { useSave } from "./useSave";

type Me = StudioResponse<"GET /api/me">;

function usePreference() {
  return useSave<StorePreferences, StorePreferences>({
    queryKey: keys.preferences,
    run: (body) => api.request("PATCH /api/preferences", { body }),
    apply: (data, patch) => ({ ...data, ...patch }),
  });
}

/** Uncensored is the one feature a person turns off for themselves; groups decide the rest. */
function useUncensored() {
  return useSave<Me, boolean>({
    queryKey: keys.me,
    // Studio answers with the account alone, so /api/me refetches for its plugins and version.
    run: async (on) => {
      await api.request("PUT /api/me/features", { body: { uncensoredModels: !on } });
    },
    apply: (account, on) => ({
      ...account,
      access: {
        ...account.access,
        features: { ...account.access.features, uncensoredModels: on },
      },
    }),
  });
}

/** Settings › Preferences: how Studio works for this account, saved with it. */
export function Preferences() {
  const preferences = useQuery(queries.preferences());
  const features = useAccount().data?.access.features ?? {};
  const save = usePreference();
  const uncensored = useUncensored();
  const recent = useKeepRecent();
  const data = preferences.data;
  if (!data)
    return preferences.error ? (
      <LoadFailed error={preferences.error}>Couldn't load Preferences.</LoadFailed>
    ) : (
      <LoadingState fill label="Loading Preferences" />
    );
  return (
    <Stack gap="lg">
      <SettingGroup title="Gallery">
        <SettingRow
          label="Tile Captions"
          description="Show each tile's title and details on phones. Desktop shows them on hover."
        >
          <Switch
            aria-label="Tile Captions"
            checked={!!data.tileCaptions}
            onChange={(event) => save.mutate({ tileCaptions: event.currentTarget.checked })}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Model Access">
        <SettingRow
          label="Uncensored"
          description="Offer uncensored models and allow explicit prompt ideas and Dream themes."
        >
          <Switch
            aria-label="Uncensored"
            checked={!!features.uncensoredModels}
            onChange={(event) => uncensored.mutate(event.currentTarget.checked)}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Prompts">
        <SettingRow
          label="Keep Recent Prompts"
          description="Offer your recent prompts in the composer's history. Pinned prompts stay either way."
        >
          <Switch
            aria-label="Keep Recent Prompts"
            checked={!!recent.keep}
            onChange={(event) => recent.change.mutate(event.currentTarget.checked)}
          />
        </SettingRow>
      </SettingGroup>
    </Stack>
  );
}
