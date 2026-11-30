import { Alert, SegmentedControl, Stack, Switch } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";

import {
  type DreamLimit,
  type DreamOverride,
  type DreamTiming,
  maxDreamIdleMinutes,
} from "../../../../shared/dream";
import { LoadingState } from "../../ui/LoadingState";
import { NumberSetting } from "../../ui/NumberSetting";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { deploymentQuery, lockedNote, useDeploymentSetting } from "./deployment";
import { DeploymentFlagRow } from "./DeploymentFlagRow";

const onOff = [
  { value: "true", label: "On" },
  { value: "false", label: "Off" },
];

export function DreamAdministration() {
  const deployment = useQuery(deploymentQuery);
  const save = useDeploymentSetting();
  if (deployment.isPending) return <LoadingState label="Loading Dream" fill />;
  if (deployment.error) return <Alert color="red">{deployment.error.message}</Alert>;
  const delay = (name: DreamTiming, label: string, description: string) => {
    const setting = deployment.data.dream[name];
    return (
      <SettingRow label={label} description={description + lockedNote(setting)}>
        <NumberSetting
          key={setting.value}
          label={label}
          value={setting.value}
          min={0}
          max={maxDreamIdleMinutes}
          disabled={setting.locked}
          onSave={(value) => save.mutate({ key: setting.key, value })}
        />
      </SettingRow>
    );
  };
  const limit = (name: DreamLimit, label: string, description: string) => {
    const setting = deployment.data.dream[`${name}Limit`];
    return (
      <SettingRow label={label} description={description + lockedNote(setting)}>
        <NumberSetting
          key={setting.value}
          label={label}
          value={setting.value}
          min={0}
          max={setting.bound}
          disabled={setting.locked}
          onSave={(value) => save.mutate({ key: setting.key, value })}
        />
      </SettingRow>
    );
  };
  const { hardCeiling, unseenOff } = deployment.data.dream;
  const selfReview = deployment.data.catalogue.find(({ key }) => key === "STUDIO_SELF_REVIEW");
  const row = (name: DreamOverride, label: string, description: string) => {
    const setting = deployment.data.dream[name];
    return (
      <SettingRow wide label={label} description={description + lockedNote(setting)}>
        <SegmentedControl
          role="radiogroup"
          aria-label={`Dream ${label}`}
          fullWidth
          value={setting.value === null ? "account" : String(setting.value)}
          disabled={setting.locked}
          data={[{ value: "account", label: "Per Account" }, ...onOff]}
          onChange={(value) =>
            save.mutate({ key: setting.key, value: value === "account" ? null : value === "true" })
          }
        />
      </SettingRow>
    );
  };
  return (
    <Stack gap="lg">
      <SettingGroup title="Account Overrides">
        {row("enabled", "Enabled", "Make new media from each account's taste.")}
        {row(
          "uncensored",
          "Uncensored",
          "Allow explicit themes, only for accounts with Uncensored Models access.",
        )}
      </SettingGroup>
      <SettingGroup title="Delays">
        {delay(
          "imageIdleMinutes",
          "Image Idle Delay",
          "Minutes after an account's latest generation request before Dream makes its images.",
        )}
        {delay(
          "imageSwitchMinutes",
          "Image Model Switch Delay",
          "Minutes the shared queue must be idle before Dream loads a different local image model or LoRA set. Dream can reuse the loaded setup during this wait.",
        )}
        {delay(
          "videoIdleMinutes",
          "Video Idle Delay",
          "Minutes after an account's latest generation request before Dream makes its videos.",
        )}
      </SettingGroup>
      <SettingGroup title="Limits">
        <SettingRow
          label="Enforce Daily Ceilings"
          description={`Apply the daily image and video limits to each account's whole day, including work before a personal reset.${lockedNote(hardCeiling)}`}
        >
          <Switch
            aria-label="Enforce Daily Ceilings"
            checked={hardCeiling.value}
            disabled={hardCeiling.locked}
            onChange={(event) =>
              save.mutate({ key: hardCeiling.key, value: event.currentTarget.checked })
            }
          />
        </SettingRow>
        {limit("dailyImages", "Daily Images", "The most images a person may let Dream make a day.")}
        {limit("dailyVideos", "Daily Videos", "The most videos a person may let Dream make a day.")}
        <SettingRow
          label="Allow Pause Off"
          description={`People may set Pause After Unseen to 0, so Dream never waits.${lockedNote(unseenOff)}`}
        >
          <Switch
            aria-label="Allow Pause Off"
            checked={unseenOff.value}
            disabled={unseenOff.locked}
            onChange={(event) =>
              save.mutate({ key: unseenOff.key, value: event.currentTarget.checked })
            }
          />
        </SettingRow>
        {limit(
          "pauseAfterUnseen",
          "Pause After Unseen",
          "The most unseen results a person may let Dream wait on before it pauses.",
        )}
      </SettingGroup>
      {selfReview && (
        <SettingGroup title="Review">
          <DeploymentFlagRow
            flag={selfReview}
            onChange={(value) => save.mutate({ key: selfReview.key, value })}
          />
        </SettingGroup>
      )}
    </Stack>
  );
}
