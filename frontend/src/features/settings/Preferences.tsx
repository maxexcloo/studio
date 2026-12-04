import { Alert, Button, Group, SegmentedControl, Stack, Switch } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";

import type { GalleryWorkPreference } from "../../../../shared/account-preferences";
import { LoadingState } from "../../ui/LoadingState";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useKeepRecentPrompts } from "../generation/PromptHistory";
import { preferencesQuery, useSavePreferences, useTileCaptions } from "./accountPreferences";

const galleryWorkChoices = [
  { value: "none", label: "None" },
  { value: "running", label: "In Progress" },
  { value: "queued", label: "Queued" },
];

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
/** Which unfinished work the gallery shows: none (unsaved), work in progress, or queued work too. */
function GalleryWork() {
  const status = useQuery(preferencesQuery).data;
  const save = useSavePreferences();
  if (!status) return null;
  return (
    <SettingRow
      wide
      label="Unfinished Work"
      description="Choose which generations appear in the gallery before they finish."
    >
      <SegmentedControl
        aria-label="Unfinished Work"
        fullWidth
        data={galleryWorkChoices}
        value={status.preferences.galleryWork || "none"}
        onChange={(choice) => save.mutate({ galleryWork: choice as GalleryWorkPreference })}
      />
    </SettingRow>
  );
}

function PreferenceLoadFailed({
  title,
  error,
  fetching,
  retry,
}: {
  title: string;
  error: Error;
  fetching: boolean;
  retry: () => void;
}) {
  return (
    <Alert color="red" title={title}>
      <Group justify="space-between">
        {error.message}
        <Button variant="default" disabled={fetching} onClick={retry}>
          Retry
        </Button>
      </Group>
    </Alert>
  );
}

/** Settings › Preferences: how Studio works for this account, saved with it. */
export function Preferences() {
  const keep = useKeepRecentPrompts(true);
  const [tileCaptions, setTileCaptions] = useTileCaptions();
  const preferences = useQuery(preferencesQuery);
  const { data } = preferences;
  const save = useSavePreferences();
  if (!data)
    return preferences.error ? (
      <PreferenceLoadFailed
        title="Couldn't Load Preferences"
        error={preferences.error}
        fetching={preferences.isFetching}
        retry={() => void preferences.refetch()}
      />
    ) : (
      <LoadingState fill label="Loading Preferences" />
    );
  const access = modelChoices.filter(({ key }) => data.grants[key]);
  const { history } = keep;
  return (
    <Stack gap="lg">
      {/* Settings run A–Z, then Export. */}
      <SettingGroup title="Gallery">
        <SettingRow
          label="Tile Captions"
          description="Show each tile's title and details on phones. Desktop shows them on hover."
        >
          <Switch
            aria-label="Tile Captions"
            checked={tileCaptions}
            onChange={(event) => setTileCaptions(event.currentTarget.checked)}
          />
        </SettingRow>
        <GalleryWork />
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
      {access.length > 0 && (
        <SettingGroup title="Model Access">
          {access.map(({ key, label, description }) => (
            <SettingRow key={key} label={label} description={description}>
              <Switch
                aria-label={label}
                checked={data.preferences[key]}
                onChange={(event) => save.mutate({ [key]: event.currentTarget.checked })}
              />
            </SettingRow>
          ))}
        </SettingGroup>
      )}
      <SettingGroup title="Prompts">
        {history.data ? (
          <SettingRow
            label="Keep Recent Prompts"
            description="Offer your recent prompts in the composer's history. Pinned prompts stay either way."
          >
            <Switch
              aria-label="Keep Recent Prompts"
              checked={history.data.enabled}
              onChange={(event) => keep.change.mutate(event.currentTarget.checked)}
            />
          </SettingRow>
        ) : history.error ? (
          <PreferenceLoadFailed
            title="Couldn't Load Prompt Preferences"
            error={history.error}
            fetching={history.isFetching}
            retry={() => void history.refetch()}
          />
        ) : (
          <LoadingState label="Loading Prompt Preferences" />
        )}
      </SettingGroup>
    </Stack>
  );
}
