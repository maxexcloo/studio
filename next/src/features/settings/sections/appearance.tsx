import { RadioGroup } from "@kobalte/core/radio-group";
import { For } from "solid-js";
import type { StoreMotion } from "studio-web/types";

import { startHud } from "../../../lib/hud";
import { usePreferences, useSavePreferences } from "../../../queries/settings";
import { PRESETS, saveTheme, theme, type Theme } from "../../../theme/presets";
import { Segmented } from "../../../ui/segmented";
import { SwitchRow } from "../../../ui/switch";
import { Group, Row } from "../form";
import { local, saveLocal } from "../local";

let stopHud: (() => void) | undefined;
const showHud = (on: boolean) => {
  saveLocal({ hud: on });
  stopHud?.();
  stopHud = on ? startHud() : undefined;
};

/** Appearance: colour scheme and preset for this device; captions and animations follow the account. */
export default function Appearance() {
  const preferences = usePreferences();
  const save = useSavePreferences();
  return (
    <>
      <Group title="Theme">
        <Row label="Colour Scheme">
          <Segmented<Theme["mode"]>
            label="Colour Scheme"
            value={theme.mode}
            onChange={(mode) => saveTheme({ mode })}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </Row>
        <RadioGroup
          value={theme.preset}
          onChange={(preset) => saveTheme({ preset })}
          class="space-y-3 py-4"
        >
          <RadioGroup.Label class="text-base md:text-sm">Preset</RadioGroup.Label>
          <div class="grid grid-cols-4 gap-2">
            <For each={PRESETS}>
              {(p) => (
                <RadioGroup.Item value={p.value}>
                  <RadioGroup.ItemInput class="peer" />
                  <RadioGroup.ItemControl class="flex min-h-16 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-md border border-border p-2 transition-colors peer-focus-visible:status-focused data-checked:border-foreground">
                    <span
                      class="size-6 rounded-full border border-border"
                      style={{ background: p.swatch }}
                    />
                    <RadioGroup.ItemLabel class="cursor-pointer text-xs">
                      {p.label}
                    </RadioGroup.ItemLabel>
                  </RadioGroup.ItemControl>
                </RadioGroup.Item>
              )}
            </For>
          </div>
        </RadioGroup>
        <Row label="Animations" hint="Off also follows your device's Reduce Motion.">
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
      </Group>
      <Group title="Gallery">
        <SwitchRow
          label="Tile Captions"
          hint="Show each tile's title under it."
          checked={preferences.data?.tileCaptions ?? true}
          onChange={(tileCaptions) => save.mutate({ tileCaptions })}
        />
        <SwitchRow
          label="Double-Tap to Star"
          hint="A single tap then waits briefly before opening. This device only."
          checked={local.doubleTapStar}
          onChange={(doubleTapStar) => saveLocal({ doubleTapStar })}
        />
      </Group>
      <Group title="Performance Probe">
        <SwitchRow
          label="Performance HUD"
          hint="Frame rate, worst frame, long tasks and tap-to-paint. This device only."
          checked={local.hud}
          onChange={showHud}
        />
      </Group>
    </>
  );
}
