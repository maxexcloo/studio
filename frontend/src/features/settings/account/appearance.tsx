import { Show } from "solid-js";

import { useSaveTheme } from "../../../app/pages/theme-sync";
import { desktop } from "../../../lib/screen/viewport";
import {
  ACCENTS,
  DEFAULT_THEME,
  DENSITIES,
  density,
  MODES,
  MOTIONS,
  PRESETS,
  SIZES,
  theme,
  WIDTHS,
  type Theme,
} from "../../../theme/presets";
import { Segmented } from "../../../ui/buttons/segmented";
import { Swatches } from "../../../ui/fields/swatches";
import { Group } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";

/** Appearance: the theme on top, then its colours, sizes, layout and motion A–Z, all saved to the account. */
export default function Appearance() {
  const saveTheme = useSaveTheme();
  const reset = (key: keyof Theme) =>
    theme[key] !== DEFAULT_THEME[key] ? () => saveTheme({ [key]: DEFAULT_THEME[key] }) : undefined;
  const segmented = <K extends Exclude<keyof Theme, "preset" | "accent" | "density">>(
    key: K,
    label: string,
    options: { value: Theme[K]; label: string }[],
    hint: string,
  ) => (
    <Row label={label} hint={hint} stack onDefault={reset(key)}>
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
      <Group>
        <Row
          label="Theme"
          hint="Its colours, corners and spacing."
          stack
          onDefault={reset("preset")}
        >
          <Swatches
            label="Theme"
            value={theme.preset}
            onChange={(preset) => saveTheme({ preset })}
            options={PRESETS}
          />
        </Row>
      </Group>
      <Group title="Display">
        <Row
          label="Accent"
          hint="Colours Generate, progress and what is on or chosen."
          stack
          onDefault={reset("accent")}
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
        {segmented("mode", "Colour Scheme", MODES, "Black is dark on a pure black page.")}
        <Row
          label="Density"
          hint="The space around controls, rows and tiles."
          stack
          onDefault={reset("density")}
        >
          <Segmented
            label="Density"
            value={density()}
            onChange={(density) => saveTheme({ density })}
            options={DENSITIES}
          />
        </Row>
        {segmented("size", "Size", SIZES, "Text and controls together.")}
        <Show when={desktop()}>
          {segmented("width", "Width", WIDTHS, "Fixed centres the app on a wide screen.")}
        </Show>
      </Group>
    </>
  );
}
