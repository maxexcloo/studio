import { Alert, SegmentedControl, Stack, Switch, Text } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  type DreamLimit,
  type DreamMixKey,
  dreamMixBudget,
  type dreamMixChoices,
  dreamMixTotal,
  dreamVideoTotals,
} from "../../../../shared/dream";
import { api } from "../../api";
import { LoadingState } from "../../ui/LoadingState";
import { NumberSetting } from "../../ui/NumberSetting";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { type Dream, type DreamSettings, dreamCountQuery, dreamQuery } from "./queries";

/** Notes a setting an administrator forces on every account. */
export const lockedByAdministrator = "Set by an administrator.";

/** Saves part of the Dream settings and shows the result at once. */
export function useDreamSettings() {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: (patch: Partial<DreamSettings>) =>
      api<Dream>("/api/dream/settings", { method: "PUT", body: JSON.stringify(patch) }),
    // Switches follow the hand at once; the reply (or a refetch after a failure) settles them.
    onMutate: (patch) =>
      client.setQueryData(
        dreamQuery.queryKey,
        (dream) => dream && { ...dream, settings: { ...dream.settings, ...patch } },
      ),
    onSuccess: (dream) => {
      client.setQueryData(dreamQuery.queryKey, dream);
      // The header polls its count only while Dream runs.
      void client.invalidateQueries({ queryKey: dreamCountQuery.queryKey });
    },
    onError: () => client.invalidateQueries({ queryKey: dreamQuery.queryKey }),
  });
}

/** The account's own Dream preferences. */
export function DreamPreferences() {
  const dream = useQuery(dreamQuery);
  const save = useDreamSettings();
  if (dream.isPending) return <LoadingState label="Loading Dream" fill />;
  if (dream.error) return <Alert color="red">{dream.error.message}</Alert>;
  const { settings, limits, locked: lockedKeys } = dream.data;
  const locked = (key: keyof DreamSettings) => lockedKeys.includes(key);
  const note = (key: keyof DreamSettings) => (locked(key) ? ` ${lockedByAdministrator}` : "");
  const toggle = (
    key: "enabled" | "images" | "useLoadedProfile" | "videos",
    label: string,
    description = "",
    name = label,
  ) => (
    <SettingRow label={label} description={description + note(key)}>
      <Switch
        aria-label={name}
        checked={settings[key]}
        disabled={locked(key)}
        onChange={(event) => save.mutate({ [key]: event.currentTarget.checked })}
      />
    </SettingRow>
  );
  const number = (
    key: DreamLimit | DreamMixKey | "clipContinuationChance",
    label: string,
    description: string,
    disabled: boolean,
    max: number,
  ) => (
    <SettingRow label={label} description={description + note(key)}>
      <NumberSetting
        key={settings[key]}
        label={label}
        value={settings[key]}
        min={key === "pauseAfterUnseen" && max > 0 ? 1 : 0}
        max={max}
        disabled={disabled || locked(key)}
        onSave={(value) => save.mutate({ [key]: value })}
      />
    </SettingRow>
  );
  const source = (key: DreamMixKey, label: string, description: string) =>
    number(
      key,
      label,
      `${description} Set 0 to turn it off.`,
      !settings.images && !settings.videos,
      dreamMixBudget - dreamMixTotal(settings) + settings[key],
    );
  const choice = <K extends keyof typeof dreamMixChoices>(
    key: K,
    label: string,
    description: string,
    labels: Record<DreamSettings[K], string>,
    disabled: boolean,
  ) => (
    <SettingRow wide label={label} description={description + note(key)}>
      <SegmentedControl
        fullWidth
        aria-label={label}
        value={settings[key]}
        disabled={disabled || locked(key)}
        data={Object.entries<string>(labels).map(([value, label]) => ({ value, label }))}
        onChange={(value) => save.mutate({ [key]: value })}
      />
    </SettingRow>
  );
  return (
    <Stack gap="lg">
      {/* Owner-specified order, not A–Z. */}
      <SettingGroup title="General">
        {dream.data.reason && (
          <Text size="xs" c="dimmed" role="status" aria-label="Dream Status">
            {dream.data.reason}
          </Text>
        )}
        {toggle("enabled", "Dream", "Make new media while Studio is idle.")}
        {toggle(
          "images",
          "Make Images",
          "Generate still images while Studio is idle.",
          "Enable Dream Images",
        )}
        {toggle("videos", "Make Videos", "Animate images you keep or like.", "Enable Dream Videos")}
        {number(
          "pauseAfterUnseen",
          "Pause After Unseen",
          limits.pauseAfterUnseen
            ? `Dream waits while this many cards are unseen, up to ${limits.pauseAfterUnseen}.`
            : "The administrator has disabled the unseen limit.",
          !settings.enabled || limits.pauseAfterUnseen === 0,
          limits.pauseAfterUnseen,
        )}
        {toggle(
          "useLoadedProfile",
          "Run on Loaded Model",
          "Skip the idle delay when the model is already loaded.",
        )}
      </SettingGroup>
      <SettingGroup title="Mix">
        <Text size="xs" c="dimmed">
          Set all three sources to 0 to stop Dream from starting new work.
        </Text>
        {number(
          "clipContinuationChance",
          "Clip Continuations",
          "Chance (%) to extend an eligible clip without a Target Length. Set 0 to turn it off.",
          !settings.videos,
          100,
        )}
        {choice(
          "comparisonSize",
          "Comparison Size",
          "Choose how many sides Dream compares when there's room.",
          { auto: "Auto", two: "Two Sides", preferThree: "Prefer Three" },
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
          { adaptive: "Adaptive", familiar: "Familiar", adventurous: "Adventurous" },
          !settings.images || !settings.mixNew,
        )}
        {choice(
          "imageSeries",
          "Image Series",
          "Choose how often Dream starts a four-image outing from existing work.",
          { off: "Off", occasional: "Occasional", moreOften: "More Often" },
          !settings.images || !settings.mixExisting,
        )}
        {source("mixNew", "New Ideas", "Create images from fresh prompts shaped by your taste.")}
        {choice(
          "videoRemasters",
          "Video Remasters",
          "Let Dream remaster kept or liked clips once on eligible models.",
          { never: "Never", whenEligible: "When Eligible" },
          !settings.videos,
        )}
      </SettingGroup>
      <SettingGroup title="Images">
        {number(
          "dailyImages",
          "Daily Images",
          `The most images Dream makes a day, up to ${limits.dailyImages}.`,
          !settings.images,
          limits.dailyImages,
        )}
      </SettingGroup>
      <SettingGroup title="Videos">
        {number(
          "dailyVideos",
          "Daily Videos",
          `The most videos Dream makes a day, up to ${limits.dailyVideos}.`,
          !settings.videos,
          limits.dailyVideos,
        )}
        <SettingRow
          wide
          label="Target Length"
          description={`Continue a clip after each Keep or Like until it reaches this length.${note("videoTotalSeconds")}`}
        >
          <SegmentedControl
            fullWidth
            aria-label="Target Length"
            value={settings.videoTotalSeconds}
            disabled={!settings.videos || locked("videoTotalSeconds")}
            data={dreamVideoTotals.map((seconds) => ({
              value: seconds,
              label: seconds ? `${seconds} s` : "Default",
            }))}
            onChange={(videoTotalSeconds) => save.mutate({ videoTotalSeconds })}
          />
        </SettingRow>
      </SettingGroup>
      {save.error && (
        <Alert color="red" title="Couldn't Save Dream Settings">
          {save.error.message}
        </Alert>
      )}
    </Stack>
  );
}
