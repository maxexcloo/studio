import { SegmentedControl, Stack, Switch } from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, dreamKeys, dreamQueries } from "studio-web";
import type { DreamVersionedPolicy } from "studio-web/types";

import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { NumberSetting } from "../../ui/NumberSetting";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useSave } from "./useSave";

type Policy = DreamVersionedPolicy;
type Minutes = "imageIdleMinutes" | "imageSwitchMinutes" | "videoIdleMinutes";
type Limit = "imageLimit" | "unseenLimit" | "videoLimit";
const maxMinutes = 120;
const bounds: Record<Limit, number> = {
  imageLimit: 10_000,
  unseenLimit: 2_000,
  videoLimit: 10_000,
};

/** Settings › Dream Policy: what Dream may do for every account. Each value saves at once. */
export function DreamPolicy() {
  const client = useQueryClient();
  const policy = useQuery(dreamQueries.policy());
  // Studio saves only over the version it was read at; `dream.quota` refreshes a newer one.
  const save = useSave<Policy, Partial<Policy>>({
    queryKey: dreamKeys.policy,
    run: () =>
      api.request("PUT /api/plugins/dream/policy", {
        body: client.getQueryData<Policy>(dreamKeys.policy)!,
      }),
    apply: (data, patch) => ({ ...data, ...patch }),
  });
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
          "Pause After Unseen",
          "The most unseen cards Dream allows before pausing. Set 0 to disable the cap.",
        )}
      </SettingGroup>
    </Stack>
  );
}
