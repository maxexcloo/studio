import { Show } from "solid-js";

import { desktop } from "../../../lib/viewport";
import { usePreferences, useSavePreferences } from "../../../queries/settings";
import { useSaveTheme } from "../../../theme/account";
import {
  ACCENTS,
  CORNERS,
  DENSITIES,
  MODES,
  MOTIONS,
  PRESETS,
  SIZES,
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
    hint?: string,
  ) => (
    <Row label={label} hint={hint} stack>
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
        {segmented(
          "motion",
          "Animations",
          MOTIONS,
          "Your device's Reduce Motion also turns them off.",
        )}
        {segmented("mode", "Colour Scheme", MODES)}
        <SwitchRow
          label="True Black"
          hint="When dark, a pure black page for OLED screens."
          checked={theme.trueBlack}
          onChange={(trueBlack) => saveTheme({ trueBlack })}
        />
        {segmented("corners", "Corners", CORNERS)}
        {segmented("density", "Density", DENSITIES, "The space around controls, rows and tiles.")}
        {segmented("size", "Size", SIZES, "Text and controls together.")}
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
        <SwitchRow
          label="Wide Tiles"
          checked={preferences.data?.wideTiles ?? false}
          onChange={(wideTiles) => save.mutate({ wideTiles })}
        />
      </Group>
    </>
  );
}
