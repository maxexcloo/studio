import {
  ActionIcon,
  ColorSwatch,
  ScrollArea,
  SegmentedControl,
  Stack,
  Text,
  Tooltip,
  useMantineTheme,
} from "@mantine/core";
import { Check } from "lucide-react";
import { type ReactNode, useState } from "react";

import { iconSizes } from "../theme";
import { type Appearance, appearanceChoices, themes } from "../theme/tokens";
import { useAppearance } from "./Appearance";
import { ChipPopup } from "./ChipPopup";
import { icons } from "./icons";
import { SettingGroup, SettingRow } from "./SettingRows";
import { titleCase } from "./titleCase";
import { usePhone } from "./usePhone";

type Knob = Exclude<keyof Appearance, "accent">;
const knobs: { knob: Knob; label: string; choices: Record<string, string> }[] = [
  {
    knob: "motion",
    label: "Animations",
    choices: { off: "Off", fast: "Fast", standard: "Standard", relaxed: "Relaxed" },
  },
  {
    knob: "colourScheme",
    label: "Colour Scheme",
    choices: { auto: "System", light: "Light", dark: "Dark" },
  },
  {
    knob: "corners",
    label: "Corners",
    choices: { square: "Square", soft: "Soft", round: "Round" },
  },
  {
    knob: "density",
    label: "Density",
    choices: { compact: "Compact", standard: "Standard", comfortable: "Comfortable" },
  },
  { knob: "layout", label: "Layout", choices: { full: "Full Width", fixed: "Fixed Width" } },
  {
    knob: "theme",
    label: "Theme",
    choices: Object.fromEntries(Object.entries(themes).map(([key, { label }]) => [key, label])),
  },
];
const accentName = (accent: Appearance["accent"]) =>
  accent === "studio" ? "Amber" : titleCase(accent);

function useKnobs() {
  const phone = usePhone();
  const { appearance, setAppearance } = useAppearance();
  const palette = useMantineTheme();
  const control = ({ knob, label, choices }: (typeof knobs)[number]) => (
    <SegmentedControl
      size={phone ? "sm" : undefined}
      aria-label={label}
      fullWidth
      value={appearance[knob]}
      onChange={(value) => setAppearance((previous) => ({ ...previous, [knob]: value }))}
      data={Object.entries(choices).map(([value, label]) => ({ value, label }))}
    />
  );
  const swatches = (justify: "space-around" | "start") => (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(5, max-content)",
        justifyContent: justify,
        rowGap: "var(--mantine-spacing-xs)",
      }}
    >
      {appearanceChoices.accent.map((accent) => (
        <Tooltip key={accent} label={accentName(accent)}>
          <ActionIcon
            variant="transparent"
            size={phone ? undefined : 30}
            aria-label={`Use ${accentName(accent)} Colour`}
            aria-pressed={appearance.accent === accent}
            onClick={() => setAppearance((previous) => ({ ...previous, accent }))}
          >
            <ColorSwatch color={palette.colors[accent][5]} size={26}>
              {appearance.accent === accent && <Check size={iconSizes.sm} color="black" />}
            </ColorSwatch>
          </ActionIcon>
        </Tooltip>
      ))}
    </div>
  );
  return { control, swatches };
}

/** The Appearance knobs stacked in the header's popover. */
function AppearanceControls() {
  const { control, swatches } = useKnobs();
  const labelled = (label: string, children: ReactNode) => (
    <Stack key={label} gap="xs">
      <Text size="sm" fw={500}>
        {label}
      </Text>
      {children}
    </Stack>
  );
  return (
    <Stack gap="sm">
      {labelled(knobs[0].label, control(knobs[0]))}
      {labelled("Colour", swatches("space-around"))}
      {knobs.slice(1).map((knob) => labelled(knob.label, control(knob)))}
    </Stack>
  );
}

/** Settings › Appearance: the same knobs as setting rows. */
export function AppearanceSettings() {
  const { control, swatches } = useKnobs();
  return (
    <SettingGroup>
      <SettingRow label={knobs[0].label} wide>
        {control(knobs[0])}
      </SettingRow>
      <SettingRow label="Colour" wide>
        {swatches("start")}
      </SettingRow>
      {knobs.slice(1).map((knob) => (
        <SettingRow key={knob.knob} label={knob.label} wide>
          {control(knob)}
        </SettingRow>
      ))}
    </SettingGroup>
  );
}

export function AppearanceMenu() {
  const [opened, setOpened] = useState(false);
  return (
    <ChipPopup
      title="Appearance"
      floating
      tooltip
      position="bottom-end"
      opened={opened}
      onOpenedChange={setOpened}
      target={
        <ActionIcon
          aria-label="Appearance"
          variant="subtle"
          color="gray"
          onClick={() => setOpened(!opened)}
        >
          <icons.appearance />
        </ActionIcon>
      }
    >
      <ScrollArea.Autosize mah="calc(100dvh - 145px)">
        <AppearanceControls />
      </ScrollArea.Autosize>
    </ChipPopup>
  );
}
