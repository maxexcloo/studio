// Upscale after a run: the switch and the upscale's model, size and strength, kept on the draft.
import { Show } from "solid-js";

import { useItemChoices } from "../../../app/items/item-choices";
import { edgeLabel } from "../../../app/items/upscale-sizes";
import { byName } from "../../../lib/lists/sort";
import { ready } from "../../../queries/client/client";
import { useUpscalers } from "../../../queries/models/models";
import { type Choice, Select } from "../../../ui/fields/select";
import { Slider } from "../../../ui/fields/slider";
import { SwitchRow } from "../../../ui/fields/switch";
import { Labelled } from "../../../ui/rows/group";
import { draft, updateDraft } from "../draft/draft";

/** The upscaler, size and strength a draft's upscale uses: the draft's own, else the account's upscale choices. */
export function useUpscaleAfter() {
  const choices = useItemChoices(),
    upscalers = useUpscalers();
  const engines = () => ready(upscalers) ?? [];
  const engine = () =>
    engines().find((e) => e.id === draft().upscaleModel) ??
    engines().find((e) => e.id === choices.engine(false));
  const sizes = (): Choice[] => [
    { value: "2x", label: "2×" },
    { value: "4x", label: "4×" },
    ...(engine()?.targets ?? []).map((t) => ({ value: String(t), label: edgeLabel(t) })),
  ];
  const size = () =>
    [draft().upscaleSize, choices.size()].find((s) => sizes().some((o) => o.value === s)) ?? "4x";
  // None on an upscaler that takes no strength.
  const strength = () =>
    engine()?.strength ? (draft().upscaleStrength ?? choices.strength()) : undefined;
  return { engines, engine: () => engine()?.id, size, sizes, strength, usual: choices.strength };
}

export function UpscaleAfter() {
  const after = useUpscaleAfter();
  // Each engine by its Radiance name, A–Z; twins that share one add their ID.
  const models = () =>
    after
      .engines()
      .map((e) => ({
        value: e.id,
        name:
          after.engines().filter((o) => o.name === e.name).length > 1
            ? `${e.name} · ${e.id}`
            : e.name,
      }))
      .sort(byName)
      .map((e) => ({ value: e.value, label: e.name }));
  return (
    <Show when={after.engines().length}>
      <SwitchRow
        label="Upscale"
        hint="Each image it makes is upscaled too."
        checked={draft().upscale}
        onChange={(upscale) => updateDraft({ upscale })}
      />
      <Show when={draft().upscale}>
        <div class="grid grid-cols-2 gap-2 *:min-w-0">
          <Labelled label="Model">
            <Select
              hideLabel
              label="Upscale Model"
              value={after.engine() ?? ""}
              options={models()}
              onChange={(upscaleModel) => updateDraft({ upscaleModel })}
            />
          </Labelled>
          <Labelled label="Size">
            <Select
              hideLabel
              label="Upscale Size"
              value={after.size()}
              options={after.sizes()}
              onChange={(upscaleSize) => updateDraft({ upscaleSize })}
            />
          </Labelled>
        </div>
        <Show when={after.strength() !== undefined}>
          <Slider
            label="Upscale Strength"
            hint="Lower softens added detail."
            value={after.strength()!}
            onChange={(v) => updateDraft({ upscaleStrength: v === after.usual() ? undefined : v })}
            min={0}
            max={1}
            step={0.05}
            typed={0.01}
            initial={after.usual()}
          />
        </Show>
      </Show>
    </Show>
  );
}
