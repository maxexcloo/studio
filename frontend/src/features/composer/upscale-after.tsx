// Draft Then Upscale: the switch and the upscale's model and size, kept on the draft.
import { Show } from "solid-js";

import { byName } from "../../lib/sort";
import { ready } from "../../queries/client";
import { useUpscalers } from "../../queries/edits";
import { Labelled } from "../../ui/group";
import { type Choice, Select } from "../../ui/select";
import { SwitchRow } from "../../ui/switch";
import { useItemChoices } from "../gallery/item-jobs";
import { draft, updateDraft } from "./draft";

/** A long side named as the composer names sizes: 2048 px reads 2K. */
const edgeLabel = (edge: number) => (edge % 1024 ? `${edge} px` : `${edge / 1024}K`);

/** The upscaler and size a draft's upscale uses: the draft's own, else the account's upscale choices. */
export function useUpscaleAfter() {
  const choices = useItemChoices(),
    upscalers = useUpscalers();
  const engines = () => ready(upscalers) ?? [];
  const engine = () =>
    engines().find((e) => e.id === draft().upscaleModel) ??
    engines().find((e) => e.id === choices.engine(false));
  const sizes = (): Choice[] => [
    { value: "2x", label: "2×", section: "Scale" },
    { value: "4x", label: "4×" },
    ...(engine()?.targets ?? []).map((t, i) => ({
      value: String(t),
      label: `To ${edgeLabel(t)}`,
      section: i ? undefined : "Size",
    })),
  ];
  const size = () =>
    [draft().upscaleSize, choices.size()].find((s) => sizes().some((o) => o.value === s)) ?? "2x";
  return { engines, engine: () => engine()?.id, size, sizes };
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
        label="Draft Then Upscale"
        hint="Each image it makes is upscaled too."
        checked={draft().upscale}
        onChange={(upscale) => updateDraft({ upscale })}
      />
      <Show when={draft().upscale}>
        <div class="grid grid-cols-2 gap-2 *:min-w-0">
          <Labelled label="Model">
            <Select
              label="Upscale Model"
              value={after.engine() ?? ""}
              options={models()}
              onChange={(upscaleModel) => updateDraft({ upscaleModel })}
            />
          </Labelled>
          <Labelled label="Size">
            <Select
              label="Upscale Size"
              value={after.size()}
              options={after.sizes()}
              onChange={(upscaleSize) => updateDraft({ upscaleSize })}
            />
          </Labelled>
        </div>
      </Show>
    </Show>
  );
}
