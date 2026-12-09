import { For, Show } from "solid-js";
import type { DreamConstraints, DreamSpan } from "studio-web/types";

import { useModels } from "../../queries/models";
import { Chips } from "../../ui/chips";
import { Segmented } from "../../ui/segmented";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { ASPECTS, RANGES } from "./limits";

const pick = (all: Record<string, string>, labels: string[]) =>
  Object.keys(all).filter((k) => labels.includes(all[k]));

/** The request settings a project's cards keep to; nothing chosen allows any value. */
export function ProjectLimits(props: {
  value: DreamConstraints;
  onChange: (c: DreamConstraints) => void;
}) {
  const models = useModels();
  const c = () => props.value;
  const set = (patch: Partial<DreamConstraints>) => props.onChange({ ...c(), ...patch });
  const names = () =>
    Object.fromEntries(
      (models.data ?? []).filter((m) => m.capabilities.kind === "image").map((m) => [m.id, m.name]),
    );
  const range = (key: string, bound: keyof DreamSpan, text: string) => {
    const next: DreamSpan = { ...c().ranges?.[key] };
    if (text.trim() === "" || Number.isNaN(Number(text))) delete next[bound];
    else next[bound] = Number(text);
    const ranges = { ...c().ranges, [key]: next };
    if (next.min === undefined && next.max === undefined) delete ranges[key];
    set({ ranges });
  };
  const transparent = () =>
    c().transparent === undefined ? "any" : c().transparent ? "on" : "off";
  return (
    <div class="space-y-4">
      <h3 class="text-xs text-muted">Generation Limits</h3>
      <div class="space-y-1.5">
        <span class="label">Aspects</span>
        <Chips
          label="Aspects"
          options={Object.values(ASPECTS)}
          value={(c().aspects ?? []).map((a) => ASPECTS[a] ?? a)}
          onChange={(labels) => set({ aspects: pick(ASPECTS, labels) })}
        />
      </div>
      <Show when={Object.keys(names()).length}>
        <div class="space-y-1.5">
          <span class="label">Models</span>
          <Chips
            label="Models"
            options={Object.values(names())}
            value={(c().models ?? []).map((id) => names()[id] ?? id)}
            onChange={(labels) => set({ models: pick(names(), labels) })}
          />
        </div>
      </Show>
      <SwitchRow
        label="Use LoRAs"
        hint="Off runs none."
        checked={!c().noLoras}
        onChange={(on) => set({ noLoras: !on, loras: [] })}
      />
      <div class="space-y-1.5">
        <span class="label">Transparency</span>
        <Segmented
          label="Transparency"
          value={transparent()}
          onChange={(v) => set({ transparent: v === "any" ? undefined : v === "on" })}
          options={[
            { value: "any", label: "Any" },
            { value: "off", label: "Off" },
            { value: "on", label: "On" },
          ]}
        />
      </div>
      <div class="grid grid-cols-[1fr_5rem_5rem] items-end gap-2">
        <For each={RANGES}>
          {([key, label]) => (
            <>
              <span class="pb-2.5 text-sm">{label}</span>
              <TextField
                label={`${label} Minimum`}
                placeholder="Min"
                value={String(c().ranges?.[key]?.min ?? "")}
                onChange={(v) => range(key, "min", v)}
              />
              <TextField
                label={`${label} Maximum`}
                placeholder="Max"
                value={String(c().ranges?.[key]?.max ?? "")}
                onChange={(v) => range(key, "max", v)}
              />
            </>
          )}
        </For>
      </div>
    </div>
  );
}
