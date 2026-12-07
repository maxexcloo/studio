import { SegmentedControl, Stack, Switch } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, dreamKeys, dreamQueries } from "studio-web";
import type { DreamVersionedPolicy } from "studio-web/types";

import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { NumberSetting } from "../../ui/NumberSetting";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";

type Policy = DreamVersionedPolicy;
type Minutes = "imageIdleMinutes" | "imageSwitchMinutes" | "videoIdleMinutes";
type Limit = "imageLimit" | "unseenLimit" | "videoLimit";
const maxMinutes = 120;
const bounds: Record<Limit, number> = {
  imageLimit: 10_000,
  unseenLimit: 2_000,
  videoLimit: 10_000,
};

const saving = ["dream-policy-save"];

/**
 * Saves a change at once, showing it as it is made. Studio saves only over the version it was read
 * at, so saves queue: each sends what shows, over the version the last save returned. A failure
 * reads the policy again and reports through the default notification; `dream.quota` refreshes a
 * newer one.
 */
function useSavePolicy() {
  const client = useQueryClient();
  const queryKey = dreamKeys.policy;
  return useMutation({
    mutationKey: saving,
    scope: { id: "dream-policy" },
    mutationFn: (_patch: Partial<Policy>) =>
      api.request("PUT /api/plugins/dream/policy", {
        body: client.getQueryData<Policy>(queryKey)!,
      }),
    onMutate: async (patch) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData<Policy>(queryKey, (shown) => shown && { ...shown, ...patch });
    },
    // While later changes wait, they keep showing over the newer version.
    onSuccess: (saved) =>
      client.setQueryData<Policy>(queryKey, (shown) =>
        shown && client.isMutating({ mutationKey: saving }) > 1
          ? { ...shown, version: saved.version }
          : saved,
      ),
    onError: () => client.invalidateQueries({ queryKey }),
  });
}

/** Settings › Dream Policy: what Dream may do for every account. Each value saves at once. */
export function DreamPolicy() {
  const policy = useQuery(dreamQueries.policy());
  const save = useSavePolicy();
  const data = policy.data;
  if (!data)
    return policy.error ? (
      <LoadFailed error={policy.error}>Couldn't load Dream Policy.</LoadFailed>
    ) : (
      <LoadingState fill label="Loading Dream Policy" />
    );
  const number = (key: Minutes | Limit, label: string, description: string) => (
    <SettingRow label={label} description={description}>
      <NumberSetting
        key={data[key]}
        label={label}
        value={data[key]}
        min={0}
        max={key in bounds ? bounds[key as Limit] : maxMinutes}
        onSave={(value) => save.mutate({ [key]: value })}
      />
    </SettingRow>
  );
  return (
    <Stack gap="lg">
      <SettingGroup title="Account Overrides">
        <SettingRow wide label="Dream" description="Make new media from each account's taste.">
          <SegmentedControl
            aria-label="Dream"
            fullWidth
            value={data.override || "account"}
            data={[
              { value: "account", label: "Per Account" },
              { value: "on", label: "On" },
              { value: "off", label: "Off" },
            ]}
            onChange={(value) => save.mutate({ override: value === "account" ? "" : value })}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Delays">
        {number(
          "imageIdleMinutes",
          "Image Idle Delay",
          "Minutes after an account's latest generation request before Dream makes its images.",
        )}
        {number(
          "imageSwitchMinutes",
          "Image Model Switch Delay",
          "Minutes the shared queue must be idle before Dream loads a different local image model or LoRA set. Dream can reuse the loaded setup during this wait.",
        )}
        {number(
          "videoIdleMinutes",
          "Video Idle Delay",
          "Minutes after an account's latest generation request before Dream makes its videos.",
        )}
      </SettingGroup>
      <SettingGroup title="Limits">
        {number("imageLimit", "Daily Images", "The most images a person may let Dream make a day.")}
        {number("videoLimit", "Daily Videos", "The most videos a person may let Dream make a day.")}
        <SettingRow
          label="Enforce Daily Ceilings"
          description="Apply the daily image and video limits to each account's whole day, including work before a personal reset."
        >
          <Switch
            aria-label="Enforce Daily Ceilings"
            checked={data.hardCeiling}
            onChange={(event) => save.mutate({ hardCeiling: event.currentTarget.checked })}
          />
        </SettingRow>
        {number(
          "unseenLimit",
          "Unseen Limit",
          "The most unseen cards a person may let Dream make before it pauses. Set 0 for no limit.",
        )}
      </SettingGroup>
    </Stack>
  );
}
