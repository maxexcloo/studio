import { Button, SegmentedControl, Stack, Switch } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { api, keys, queries } from "studio-web";
import type { StoreGalleryWork, StorePreferences, StudioResponse } from "studio-web/types";

import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useAccount } from "../auth/AccountGate";
import { useKeepRecent } from "../generation/composer/recentData";
import { useSave } from "./useSave";

const galleryWorkChoices: { value: StoreGalleryWork; label: string }[] = [
  { value: "none", label: "None" },
  { value: "running", label: "In Progress" },
  { value: "queued", label: "Queued" },
];

/** What the account may turn off for itself of what its group grants. */
const modelChoices = [
  {
    key: "loras",
    label: "LoRAs",
    description: "Offer the LoRAs your group allows, including in Dream.",
  },
  {
    key: "uncensoredModels",
    label: "Uncensored",
    description: "Offer uncensored models and allow explicit prompt ideas and Dream themes.",
  },
] as const;
type ModelChoice = (typeof modelChoices)[number]["key"];
type Me = StudioResponse<"GET /api/me">;

function usePreference() {
  return useSave<StorePreferences, StorePreferences>({
    queryKey: keys.preferences,
    run: (body) => api.request("PATCH /api/preferences", { body }),
    apply: (data, patch) => ({ ...data, ...patch }),
  });
}

/** Turning a choice off narrows the account's features; Studio stores the whole set it turned off. */
function useModelAccess() {
  return useSave<Me, Record<ModelChoice, boolean>>({
    queryKey: keys.me,
    // Studio answers with the account alone, so /api/me refetches for its plugins and version.
    run: async (on) => {
      await api.request("PUT /api/me/features", {
        body: { loras: !on.loras, uncensoredModels: !on.uncensoredModels },
      });
    },
    apply: (account, on) => ({
      ...account,
      access: { ...account.access, features: { ...account.access.features, ...on } },
    }),
  });
}

/** Settings › Preferences: how Studio works for this account, saved with it. */
export function Preferences() {
  const preferences = useQuery(queries.preferences());
  const features = useAccount().data?.access.features ?? {};
  const save = usePreference();
  const access = useModelAccess();
  const recent = useKeepRecent();
  const data = preferences.data;
  if (!data)
    return preferences.error ? (
      <LoadFailed error={preferences.error}>Couldn't load Preferences.</LoadFailed>
    ) : (
      <LoadingState fill label="Loading Preferences" />
    );
  const on = { loras: !!features.loras, uncensoredModels: !!features.uncensoredModels };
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
        <SettingRow
          wide
          label="Unfinished Work"
          description="Choose which generations appear in the gallery before they finish."
        >
          <SegmentedControl
            aria-label="Unfinished Work"
            fullWidth
            data={galleryWorkChoices}
            value={data.galleryWork ?? "none"}
            onChange={(choice) => save.mutate({ galleryWork: choice as StoreGalleryWork })}
          />
        </SettingRow>
        <SettingRow
          label="Export Gallery"
          description="Download every finished image and video as one ZIP."
        >
          <Button
            component="a"
            href="/api/gallery/export"
            download
            size="compact-sm"
            variant="default"
          >
            Export
          </Button>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Model Access">
        {modelChoices.map(({ key, label, description }) => (
          <SettingRow key={key} label={label} description={description}>
            <Switch
              aria-label={label}
              checked={on[key]}
              onChange={(event) => access.mutate({ ...on, [key]: event.currentTarget.checked })}
            />
          </SettingRow>
        ))}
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
