import { RadioGroup } from "@kobalte/core/radio-group";
import { For, Show } from "solid-js";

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
import { SwitchRow } from "../../../ui/switch";

/** A row of swatches picking one choice, named by their labels. */
function Swatches<T extends string>(props: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; swatch: string }[];
  /** Round dots for colours, or wide cards for themes. */
  round?: boolean;
}) {
  return (
    <RadioGroup
      value={props.value}
      onChange={(v) => props.onChange(v as T)}
      aria-label={props.label}
      class={props.round ? "flex flex-wrap gap-2" : "grid grid-cols-4 gap-3"}
    >
      <For each={props.options}>
        {(o) => (
          <RadioGroup.Item value={o.value} class="flex flex-col items-center gap-1.5">
            <RadioGroup.ItemInput class="peer" />
            <RadioGroup.ItemControl
              class={[
                "cursor-pointer border border-border transition-shadow peer-focus-visible:status-focused data-checked:border-foreground data-checked:ring-2 data-checked:ring-foreground data-checked:ring-offset-2 data-checked:ring-offset-surface",
                props.round ? "size-7 rounded-full" : "aspect-3/2 w-full rounded-md",
              ]}
              style={{ background: o.swatch }}
            />
            <RadioGroup.ItemLabel
              class={[
                "cursor-pointer text-xs text-muted data-checked:text-foreground",
                props.round && "sr-only",
              ]}
            >
              {o.label}
            </RadioGroup.ItemLabel>
          </RadioGroup.Item>
        )}
      </For>
    </RadioGroup>
  );
}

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
        {segmented("density", "Density", DENSITIES)}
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
