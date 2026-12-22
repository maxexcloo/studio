import { Show } from "solid-js";

import { desktop } from "../../../lib/viewport";
import { usePreferences, useSavePreferences } from "../../../queries/settings";
import { useSaveTheme } from "../../../theme/account";
import {
  ACCENTS,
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

/** The density in effect: unset, tokens.css spaces each preset, and every phone as Standard. */
const density = () =>
  theme.density !== "theme"
    ? theme.density
    : desktop()
      ? (
          {
            bloom: "standard",
            darkroom: "compact",
            deepsea: "comfortable",
            studio: "standard",
          } as const
        )[theme.preset]
      : "standard";

/** Appearance: the theme, then its colours, sizes, layout and motion, all saved to the account. */
export default function Appearance() {
  const preferences = usePreferences();
  const save = useSavePreferences();
  const saveTheme = useSaveTheme();
  const segmented = <K extends Exclude<keyof Theme, "preset" | "accent" | "density">>(
    key: K,
    label: string,
    options: { value: Theme[K]; label: string }[],
    hint: string,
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
        <Row label="Theme" hint="Its colours, corners and spacing." stack>
          <Swatches
            label="Theme"
            value={theme.preset}
            onChange={(preset) => saveTheme({ preset })}
            options={PRESETS}
          />
        </Row>
        {segmented("mode", "Colour Scheme", MODES, "Black is dark on a pure black page.")}
        <Row label="Accent" hint="Colours Generate, stars and progress." stack>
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
        {segmented("size", "Size", SIZES, "Text and controls together.")}
        <Row label="Density" hint="The space around controls, rows and tiles." stack>
          <Segmented
            label="Density"
            value={density()}
            onChange={(density) => saveTheme({ density })}
            options={DENSITIES}
          />
        </Row>
        <Show when={desktop()}>
          {segmented("width", "Width", WIDTHS, "Fixed centres the app on a wide screen.")}
        </Show>
        {segmented(
          "motion",
          "Animations",
          MOTIONS,
          "Your device's Reduce Motion also turns them off.",
        )}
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
          hint="Pin each tile's title under it. When off, desktop shows it on hover."
          checked={preferences.data?.tileCaptions ?? false}
          onChange={(tileCaptions) => save.mutate({ tileCaptions })}
        />
      </Group>
    </>
  );
}
