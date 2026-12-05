// The composer's Presets section: apply a Library preset, which can be undone, and save the current
// settings as one, holding only the parts chosen (legacy's prompt, negative, settings, size, LoRAs).
import type { JSONValue } from "studio-web/types";

import type { Profile } from "@/data/models";
import { applyPreset, type Compose, resetSettings } from "@/state/compose";
import { createStore } from "@/state/store";
import { changeWithUndo } from "@/state/undo";
import type { Field } from "@/ui/types";

const PARTS = [
  ["prompt", "Prompt"],
  ["negative", "Negative Prompt"],
  ["settings", "Settings"],
  ["size", "Size"],
  ["loras", "LoRAs"],
] as const;
type Part = (typeof PARTS)[number][0];

/** The parts a new preset holds; every part by default, and at least one. */
const parts = createStore<readonly Part[]>(PARTS.map(([part]) => part));
export const usePresetParts = parts.useValue;

/** The settings each part takes; Settings is every other field the composer sets. */
const OWN: Record<Exclude<Part, "prompt" | "settings">, string> = {
  loras: "loras",
  negative: "negative_prompt",
  size: "size",
};

/** The preset data for the chosen parts; a preset of every part leaves `parts` out. */
export function presetData(state: Compose, chosen: readonly Part[]) {
  const data: Record<string, JSONValue> = {};
  const owned = new Set(Object.values(OWN));
  for (const [key, value] of Object.entries(state.settings)) {
    if (value === undefined || key === "referenceIds") continue;
    const part = (Object.keys(OWN) as (keyof typeof OWN)[]).find((each) => OWN[each] === key);
    if (part ? chosen.includes(part) : chosen.includes("settings") && !owned.has(key))
      data[key] = value as JSONValue;
  }
  if (chosen.includes("prompt") && state.prompt.trim()) data.prompt = state.prompt;
  if (chosen.length < PARTS.length) data.parts = [...chosen];
  return data;
}

type Context = {
  chosen: readonly Part[];
  profile: Profile;
  save?: (data: Record<string, JSONValue>) => void;
  state: Compose;
};

export function presetFields({ chosen, profile, save, state }: Context): Field[] {
  const fields: Field[] = [];
  if (profile.presets.length)
    fields.push({
      id: "preset",
      kind: "choice",
      label: "Preset",
      onChange: (id) => {
        const preset = profile.presets.find((each) => each.id === id);
        if (preset)
          changeWithUndo(`Applied ${preset.name}`, () => applyPreset(preset.id, preset.data));
        else resetSettings();
      },
      options: [
        { label: "None", value: "none" },
        ...profile.presets.map((preset) => ({ label: preset.name, value: preset.id })),
      ],
      style: "menu",
      value: state.preset ?? "none",
    });
  if (!save) return fields;
  for (const [part, label] of PARTS)
    fields.push({
      ...(part === "settings"
        ? { description: "Steps, guidance, sampler, seed and the rest" }
        : {}),
      id: `part-${part}`,
      kind: "toggle",
      label: `Save ${label}`,
      onChange: (on) => {
        const next = on ? [...chosen, part] : chosen.filter((each) => each !== part);
        if (next.length)
          parts.set(PARTS.map(([each]) => each).filter((each) => next.includes(each)));
      },
      value: chosen.includes(part),
    });
  fields.push({
    action: {
      icon: "bookmark",
      key: "save",
      onPress: () => save(presetData(state, chosen)),
      title: "Save as Preset",
    },
    id: "save-preset",
    kind: "button",
  });
  return fields;
}
