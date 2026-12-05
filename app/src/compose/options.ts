// The composer's options form: everything without a chip, in one list of field descriptors that
// both platforms render. Model, count, size, references and LoRAs live on their chips.
import type { Profile } from "@/data/compose";
import {
  applyPreset,
  type Compose,
  resetSettings,
  setSettings,
  type Settings,
  toggleCompare,
  valueOf,
} from "@/state/compose";
import type { Field, FormSection } from "@/ui/types";

import { sizeLabel } from "./size";

type Context = {
  askText: string;
  /** Applies a plain-words change through the assistant; absent when it is off. */
  change?: (text: string) => void;
  estimate?: string;
  profile: Profile;
  profiles: Profile[];
  savePreset?: () => void;
  setAskText: (text: string) => void;
  state: Compose;
};

/**
 * A number the model may leave to its default. Radiance gap: model cards publish no ranges for
 * steps, guidance or video length, so these take any number and Radiance checks them on submit.
 */
const numberField = (
  state: Compose,
  profile: Profile,
  key: "guidance_scale" | "num_inference_steps" | "seconds" | "seed",
  label: string,
): Field => ({
  id: key,
  kind: "text",
  label,
  numeric: true,
  // Unfinished text such as "-" changes nothing until it reads as a number or is cleared.
  onChange: (text) => {
    const value = Number(text.trim());
    if (text.trim() === "") setSettings({ [key]: undefined });
    else if (Number.isFinite(value)) setSettings({ [key]: value });
  },
  placeholder: key === "seed" ? "Random" : "Model Default",
  value: String(valueOf(state, profile, key) ?? ""),
});

const choice = (
  id: keyof Settings,
  label: string,
  values: string[],
  value: string | undefined,
): Field => ({
  id,
  kind: "choice",
  label,
  onChange: (next) => setSettings({ [id]: next === "default" ? undefined : next }),
  options: [
    { label: "Model Default", value: "default" },
    ...values.map((each) => ({ label: each, value: each })),
  ],
  style: "menu",
  value: value ?? "default",
});

export function composerSections(context: Context): FormSection[] {
  const { askText, change, estimate, profile, profiles, savePreset, setAskText, state } = context;
  const video = profile.kind === "video";
  const sections: FormSection[] = [];
  const add = (section: FormSection) => section.fields.length > 0 && sections.push(section);
  const size = valueOf(state, profile, "size");

  add({
    fields: [
      {
        id: "negative",
        kind: "text",
        label: "Negative Prompt",
        multiline: true,
        onChange: (text) => setSettings({ negative_prompt: text || undefined }),
        placeholder: "What to leave out",
        value: valueOf(state, profile, "negative_prompt") ?? "",
      },
    ],
    footer: [profile.name, sizeLabel(size), estimate].filter(Boolean).join(" · "),
    id: "negative",
    title: "Negative Prompt",
  });

  if (video)
    add({
      fields: [numberField(state, profile, "seconds", "Length in Seconds")],
      id: "video",
      title: "Video",
    });

  const loras = state.settings.loras ?? [];
  add({
    fields: loras.map((lora): Field => ({
      format: (value) => value.toFixed(2),
      id: `lora-${lora.name}`,
      kind: "number",
      label: lora.name,
      max: 1.5,
      min: 0,
      onChange: (strength) =>
        setSettings({
          loras: loras.map((each) => (each.name === lora.name ? { ...each, strength } : each)),
        }),
      step: 0.05,
      style: "slider",
      value: lora.strength,
    })),
    id: "loras",
    title: "LoRA Strength",
  });

  const advanced: Field[] = [
    numberField(state, profile, "num_inference_steps", "Steps"),
    numberField(state, profile, "guidance_scale", "Guidance"),
  ];
  if (profile.samplers.length)
    advanced.push(
      choice("sampler", "Sampler", profile.samplers, valueOf(state, profile, "sampler")),
    );
  if (!video)
    advanced.push({
      id: "transparent",
      kind: "toggle",
      label: "Transparent Background",
      onChange: (on) => setSettings({ background: on ? "transparent" : undefined }),
      value: valueOf(state, profile, "background") === "transparent",
    });
  advanced.push(numberField(state, profile, "seed", "Seed"));
  add({ collapsed: true, fields: advanced, id: "advanced", title: "Advanced" });

  add({
    collapsed: true,
    fields: profiles
      .filter((each) => each.kind === profile.kind && each.id !== profile.id)
      .map((other): Field => ({
        id: `compare-${other.id}`,
        kind: "toggle",
        label: other.name,
        onChange: () => toggleCompare(other.id),
        value: state.compare.includes(other.id),
      })),
    footer: "Runs the same prompt on each model you pick",
    id: "compare",
    title: "Compare",
  });

  const presets: Field[] = profile.presets.length
    ? [
        {
          id: "preset",
          kind: "choice",
          label: "Preset",
          onChange: (id) => {
            const preset = profile.presets.find((each) => each.id === id);
            if (preset) applyPreset(preset.id, preset.data);
            else resetSettings();
          },
          options: [
            { label: "None", value: "none" },
            ...profile.presets.map((preset) => ({ label: preset.name, value: preset.id })),
          ],
          style: "menu",
          value: state.preset ?? "none",
        },
      ]
    : [];
  if (savePreset)
    presets.push({
      action: { icon: "bookmark", key: "save", onPress: savePreset, title: "Save as Preset" },
      id: "save-preset",
      kind: "button",
    });
  add({ fields: presets, id: "presets", title: "Presets" });

  const changes: Field[] = [];
  if (change)
    changes.push(
      {
        id: "ask",
        kind: "text",
        label: "Ask for a Change",
        onChange: setAskText,
        placeholder: "e.g. sharper, lock the seed",
        value: askText,
      },
      {
        action: {
          icon: "ai",
          key: "apply",
          onPress: () => {
            if (askText.trim()) change(askText.trim());
            setAskText("");
          },
          title: "Apply Change",
        },
        id: "apply",
        kind: "button",
      },
    );
  changes.push({
    action: {
      icon: "retry",
      key: "reset",
      onPress: resetSettings,
      title: "Reset to Model Defaults",
    },
    id: "reset",
    kind: "button",
  });
  add({ fields: changes, id: "changes", title: "Changes" });
  return sections;
}
