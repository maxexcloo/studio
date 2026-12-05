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
import { useState } from "react";

import { titleCase } from "../../shared/titles";
import { type Appearance, appearanceChoices, themes } from "../theme/tokens";
import { useAppearance } from "./Appearance";
import { ChipPopup } from "./ChipPopup";
import { icons } from "./icons";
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

/** The Appearance knobs, in the header's popover and in Settings › Appearance. */
export function AppearanceControls() {
  const phone = usePhone();
  const { appearance, setAppearance } = useAppearance();
  const palette = useMantineTheme();
  const knob = ({ knob, label, choices }: (typeof knobs)[number]) => (
    <Stack key={knob} gap={6}>
      <Text size="sm" fw={500}>
        {label}
      </Text>
      <SegmentedControl
        size={phone ? "sm" : undefined}
        aria-label={label}
        fullWidth
        value={appearance[knob]}
        onChange={(value) => setAppearance((previous) => ({ ...previous, [knob]: value }))}
        data={Object.entries(choices).map(([value, label]) => ({ value, label }))}
      />
    </Stack>
  );
  return (
    <Stack gap="sm">
      {knob(knobs[0])}
      <Stack gap={6}>
        <Text size="sm" fw={500}>
          Colour
        </Text>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(5, max-content)",
            justifyContent: "space-around",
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
                  {appearance.accent === accent && <Check size={15} color="black" />}
                </ColorSwatch>
              </ActionIcon>
            </Tooltip>
          ))}
        </div>
      </Stack>
      {knobs.slice(1).map(knob)}
    </Stack>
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
          <icons.appearance size={19} />
        </ActionIcon>
      }
    >
      <ScrollArea.Autosize mah="calc(100dvh - 145px)">
        <AppearanceControls />
      </ScrollArea.Autosize>
    </ChipPopup>
  );
}
