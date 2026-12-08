import { ActionIcon, Button, NumberInput, Select, Stack, Switch, Tooltip } from "@mantine/core";
import { memo, useState } from "react";

import { iconSizes } from "../../../theme";
import { ChipPopup } from "../../../ui/ChipPopup";
import { icons } from "../../../ui/icons";
import { iconChipProps } from "../chip";
import { type Settings, setSettings, useDraft } from "./draft";
import { useComposerProfile } from "./profile";

const qualities = ["low", "medium", "high"];
const title = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/**
 * The Settings chip: what the model lets a run change beyond its chips, A–Z. A field left empty
 * runs at the model's default, shown as its placeholder.
 */
export const SettingsPicker = memo(function SettingsPicker() {
  const { profile } = useComposerProfile();
  const settings = useDraft((draft) => draft.settings);
  const kind = useDraft((draft) => draft.kind);
  const [opened, setOpened] = useState(false);
  const fallback = (key: keyof Settings) => {
    const value = profile?.defaults[key];
    return value === undefined || value === null ? "Model Default" : String(value);
  };
  const number = (
    key: keyof Settings,
    label: string,
    range: { min: number; max?: number; step?: number },
  ) => (
    <NumberInput
      key={key}
      label={label}
      placeholder={fallback(key)}
      value={(settings[key] as number | undefined) ?? ""}
      onChange={(value) => setSettings({ [key]: value === "" ? undefined : Number(value) })}
      {...range}
    />
  );
  const quality = (choices: string[]) => (
    <Select
      key="quality"
      label="Quality"
      placeholder={fallback("quality")}
      clearable
      comboboxProps={{ withinPortal: false }}
      data={choices.map((value) => ({ label: title(value), value }))}
      value={settings.quality ?? null}
      onChange={(quality) => setSettings({ quality: quality ?? undefined })}
    />
  );
  const fields = profile?.cloud
    ? [profile.qualities && quality(profile.qualities)]
    : [
        number("guidance_scale", "Guidance", { max: 30, min: 0, step: 0.5 }),
        kind === "image" && !profile?.fixedSteps && quality(qualities),
        !!profile?.samplers.length && (
          <Select
            key="sampler"
            label="Sampler"
            placeholder={fallback("sampler")}
            clearable
            comboboxProps={{ withinPortal: false }}
            data={profile.samplers}
            value={settings.sampler ?? null}
            onChange={(sampler) => setSettings({ sampler: sampler ?? undefined })}
          />
        ),
        <NumberInput
          key="seed"
          label="Seed"
          placeholder="Random"
          min={0}
          allowDecimal={false}
          value={settings.seed ?? ""}
          onChange={(value) => setSettings({ seed: value === "" ? undefined : Number(value) })}
          rightSection={
            settings.seed !== undefined && (
              <Tooltip label="Use a Random Seed">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="sm"
                  aria-label="Use a Random Seed"
                  onClick={() => setSettings({ seed: undefined })}
                >
                  <icons.seed size={iconSizes.md} />
                </ActionIcon>
              </Tooltip>
            )
          }
        />,
        !profile?.fixedSteps && number("num_inference_steps", "Steps", { max: 200, min: 1 }),
        profile?.transparent && (
          <Switch
            key="background"
            label="Transparent Background"
            checked={settings.background === "transparent"}
            onChange={(event) =>
              setSettings({ background: event.currentTarget.checked ? "transparent" : undefined })
            }
          />
        ),
      ];
  // A cloud model without choices has nothing to set.
  if (!fields.some(Boolean)) return null;
  return (
    <ChipPopup
      title="Settings"
      tooltip
      floating
      position="top"
      opened={opened}
      onOpenedChange={setOpened}
      target={
        <Button
          {...iconChipProps}
          aria-label="Settings"
          aria-expanded={opened}
          onClick={() => setOpened(!opened)}
        >
          <icons.prompt size={iconSizes.md} />
        </Button>
      }
    >
      <Stack gap="sm">{fields}</Stack>
    </ChipPopup>
  );
});
