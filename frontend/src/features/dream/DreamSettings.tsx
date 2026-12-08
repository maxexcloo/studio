import { Button, SegmentedControl, Stack, Switch, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { type DreamState, api, dreamKeys, dreamQueries } from "studio-web";
import type { DreamPersonal } from "studio-web/types";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { NumberSetting } from "../../ui/NumberSetting";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useSave } from "../settings/useSave";

type Mix = "mixComparisons" | "mixExisting" | "mixNew";
type Choice = "comparisonSize" | "exploration" | "imageSeries" | "upscaleKept" | "videoRemasters";
const mixBudget = 100;
const targetLengths = { 0: "Default", 20: "20 s", 30: "30 s" };
const choices: Record<Choice, Record<string, string>> = {
  comparisonSize: { auto: "Auto", two: "Two Sides", preferThree: "Prefer Three" },
  exploration: { adaptive: "Adaptive", familiar: "Familiar", adventurous: "Adventurous" },
  imageSeries: { off: "Off", occasional: "Occasional", moreOften: "More Often" },
  upscaleKept: { off: "Off", "2x": "2×", "4x": "4×" },
  videoRemasters: { never: "Never", whenEligible: "When Eligible" },
};

/** Dream › Dream Settings…: the account's own Dream, within the administrator's Dream Policy. */
export function DreamSettings({ onClose }: { onClose: () => void }) {
  const id = useId();
  return (
    <PhoneModal id={id} opened title="Dream Settings" size="lg" onClose={closeWhenTop(id, onClose)}>
      <DreamSettingsForm />
      <DialogFooter>
        <Button onClick={onClose}>Done</Button>
      </DialogFooter>
    </PhoneModal>
  );
}

/** Each setting saves as it changes. */
function DreamSettingsForm() {
  const state = useQuery(dreamQueries.state());
  const save = useSave<DreamState, Partial<DreamPersonal>>({
    queryKey: dreamKeys.state,
    run: async (body) => {
      await api.request("PUT /api/plugins/dream/settings", { body });
    },
    apply: (data, patch) => ({ ...data, settings: { ...data.settings, ...patch } }),
  });
  const allocate = useSave<DreamState, DreamState["allocation"]>({
    queryKey: dreamKeys.state,
    run: async (body) => {
      await api.request("PUT /api/plugins/dream/allocation", { body });
    },
    apply: (data, allocation) => ({ ...data, allocation }),
  });
  const data = state.data;
  if (!data)
    return state.error ? (
      <LoadFailed error={state.error}>Couldn't load Dream.</LoadFailed>
    ) : (
      <LoadingState fill label="Loading Dream" />
    );
  const { allocation, limits, settings } = data;
  const locked = (key: keyof DreamPersonal) => data.locked?.includes(key) ?? false;
  const note = (key: keyof DreamPersonal) => (locked(key) ? " Set by an administrator." : "");
  const making = settings.images || settings.videos;
  const toggle = (key: "enabled" | "images" | "videos", label: string, description: string) => (
    <SettingRow label={label} description={description + note(key)}>
      <Switch
        aria-label={label}
        checked={settings[key]}
        disabled={locked(key)}
        onChange={(event) => save.mutate({ [key]: event.currentTarget.checked })}
      />
    </SettingRow>
  );
  const source = (key: Mix, label: string, description: string) => (
    <SettingRow label={label} description={`${description} Set 0 to turn it off.${note(key)}`}>
      <NumberSetting
        label={label}
        value={settings[key]}
        min={0}
        max={
          mixBudget -
          settings.mixComparisons -
          settings.mixExisting -
          settings.mixNew +
          settings[key]
        }
        disabled={!making || locked(key)}
        onSave={(value) => save.mutate({ [key]: value })}
      />
    </SettingRow>
  );
  const choice = (key: Choice, label: string, description: string, disabled: boolean) => (
    <SettingRow wide label={label} description={description + note(key)}>
      <SegmentedControl
        fullWidth
        aria-label={label}
        value={settings[key]}
        disabled={disabled || locked(key)}
        data={Object.entries(choices[key]).map(([value, label]) => ({ value, label }))}
        onChange={(value) => save.mutate({ [key]: value })}
      />
    </SettingRow>
  );
  const daily = (kind: "image" | "video", label: string) => {
    const ceiling = limits[`${kind}Limit`];
    const value = allocation[`${kind}Limit`] ?? ceiling;
    return (
      <SettingRow
        label={label}
        description={`The most ${kind}s Dream makes a day, up to ${ceiling}.`}
      >
        <NumberSetting
          label={label}
          value={value}
          min={0}
          max={ceiling}
          disabled={!settings[`${kind}s`]}
          onSave={(next) => allocate.mutate({ ...allocation, [`${kind}Limit`]: next })}
        />
      </SettingRow>
    );
  };
  return (
    <Stack gap="lg">
      {/* Owner order: General, Mix, Images, Videos. */}
      <SettingGroup title="General">
        {(data.paused || data.error) && (
          <Text size="xs" c="dimmed" role="status" aria-label="Dream Status">
            {data.paused ? "Dream is paused." : data.error}
          </Text>
        )}
        {toggle("enabled", "Dream", "Make new media while Studio is idle.")}
        {toggle("images", "Make Images", "Generate still images while Studio is idle.")}
        {toggle("videos", "Make Videos", "Animate images you keep or like.")}
        <SettingRow
          label="Pause After Unseen"
          description={
            (limits.unseenLimit
              ? `Dream waits while this many cards are unseen, up to ${limits.unseenLimit}.`
              : "The administrator has disabled the unseen limit.") + note("pauseAfterUnseen")
          }
        >
          <NumberSetting
            label="Pause After Unseen"
            value={settings.pauseAfterUnseen}
            min={limits.unseenLimit ? 1 : 0}
            max={limits.unseenLimit}
            disabled={!settings.enabled || !limits.unseenLimit || locked("pauseAfterUnseen")}
            onSave={(pauseAfterUnseen) => save.mutate({ pauseAfterUnseen })}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Mix">
        <Text size="xs" c="dimmed">
          Set all three sources to 0 to stop Dream from starting new work.
        </Text>
        <SettingRow
          label="Clip Continuations"
          description={`Chance (%) to extend an eligible clip without a Target Length. Set 0 to turn it off.${note("clipContinuations")}`}
        >
          <NumberSetting
            label="Clip Continuations"
            value={settings.clipContinuations}
            min={0}
            max={100}
            disabled={!settings.videos || locked("clipContinuations")}
            onSave={(clipContinuations) => save.mutate({ clipContinuations })}
          />
        </SettingRow>
        {choice(
          "comparisonSize",
          "Comparison Size",
          "Choose how many sides Dream compares when there's room.",
          !settings.images || !settings.mixComparisons,
        )}
        {source(
          "mixComparisons",
          "Comparisons",
          "Compare how models or settings handle the same prompt.",
        )}
        {source(
          "mixExisting",
          "Existing Work",
          "Recreate, vary or build a series from images you've kept or liked.",
        )}
        {choice(
          "exploration",
          "Exploration",
          "Bias New Ideas towards familiar territory or trying something different.",
          !settings.images || !settings.mixNew,
        )}
        {choice(
          "imageSeries",
          "Image Series",
          "Choose how often Dream starts a four-image outing from existing work.",
          !settings.images || !settings.mixExisting,
        )}
        {source("mixNew", "New Ideas", "Create images from fresh prompts shaped by your taste.")}
        {choice(
          "videoRemasters",
          "Video Remasters",
          "Let Dream remaster kept or liked clips once on eligible models.",
          !settings.videos,
        )}
        {choice(
          "upscaleKept",
          "Upscale Kept Results",
          "Upscale each image or clip you keep or like, on the first upscaler that takes it.",
          false,
        )}
      </SettingGroup>
      <SettingGroup title="Images">{daily("image", "Daily Images")}</SettingGroup>
      <SettingGroup title="Videos">
        {daily("video", "Daily Videos")}
        <SettingRow
          wide
          label="Target Length"
          description={`Continue a clip after each Keep or Like until it reaches this length.${note("targetLength")}`}
        >
          <SegmentedControl
            fullWidth
            aria-label="Target Length"
            value={String(settings.targetLength)}
            disabled={!settings.videos || locked("targetLength")}
            data={Object.entries(targetLengths).map(([value, label]) => ({ value, label }))}
            onChange={(value) => save.mutate({ targetLength: Number(value) })}
          />
        </SettingRow>
      </SettingGroup>
    </Stack>
  );
}
