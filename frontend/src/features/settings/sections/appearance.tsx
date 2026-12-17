import { Show } from "solid-js";

import type { StoreMotion } from "../../../api/types.gen";
import { desktop } from "../../../lib/viewport";
import { usePreferences, useSavePreferences } from "../../../queries/settings";
import { useSaveTheme } from "../../../theme/account";
import {
  ACCENTS,
  CORNERS,
  DENSITIES,
  LAYOUTS,
  MODES,
  PRESETS,
  theme,
  WIDTHS,
  type Theme,
} from "../../../theme/presets";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { Swatches } from "../../../ui/swatches";
import { SwitchRow } from "../../../ui/switch";

/** Appearance: the theme and its knobs, captions and animations, all saved to the account. */
export default function Appearance() {
  const preferences = usePreferences();
  const save = useSavePreferences();
  const saveTheme = useSaveTheme();
  const segmented = <K extends Exclude<keyof Theme, "preset" | "accent" | "trueBlack">>(
    key: K,
    label: string,
    options: { value: Theme[K]; label: string }[],
  ) => (
    <Row label={label} stack>
      <Segmented<Theme[K]>
        label={label}
        value={theme[key]}
        onChange={(v) => saveTheme({ [key]: v })}
        options={options}
      />
    </Row>
  );
  return (
    <>
      <Group title="Display">
        <Row
          label="Accent"
          hint="Replaces the theme's colour on Generate, stars and progress."
          stack
        >
          <Swatches
            label="Accent"
            value={theme.accent}
            onChange={(accent) => saveTheme({ accent })}
            options={ACCENTS.map((a) => ({
              ...a,
              swatch: a.value === "studio" ? "var(--preset-brand)" : `var(--brand-${a.value})`,
            }))}
            round
          />
        </Row>
        <Row label="Animations" hint="Off also follows your device's Reduce Motion." stack>
          <Segmented<StoreMotion>
            label="Animations"
            value={preferences.data?.appearance?.motion ?? "standard"}
            onChange={(motion) => save.mutate({ appearance: { motion } })}
            options={[
              { value: "standard", label: "Standard" },
              { value: "fast", label: "Fast" },
              { value: "off", label: "Off" },
            ]}
          />
        </Row>
        {segmented("mode", "Colour Scheme", MODES)}
        <SwitchRow
          label="True Black"
          hint="When dark, a pure black page for OLED screens."
          checked={theme.trueBlack}
          onChange={(trueBlack) => saveTheme({ trueBlack })}
        />
        {segmented("corners", "Corners", CORNERS)}
        <Show when={desktop()}>{segmented("density", "Density", DENSITIES)}</Show>
        {segmented("layout", "Layout", LAYOUTS)}
        <Row label="Theme" stack>
          <Swatches
            label="Theme"
            value={theme.preset}
            onChange={(preset) => saveTheme({ preset })}
            options={PRESETS}
          />
        </Row>
        <Show when={desktop()}>{segmented("width", "Width", WIDTHS)}</Show>
      </Group>
      <Group title="Gallery">
        <SwitchRow
          label="Compact Days"
          hint="Days with only a few results share a row, each keeping its heading."
          checked={preferences.data?.compactDays ?? false}
          onChange={(compactDays) => save.mutate({ compactDays })}
        />
        <SwitchRow
          label="Tile Captions"
          hint="Pin each tile's title on phones. Desktop shows it on hover."
          checked={preferences.data?.tileCaptions ?? false}
          onChange={(tileCaptions) => save.mutate({ tileCaptions })}
        />
      </Group>
    </>
  );
}
