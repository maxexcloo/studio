// A preset: the model it is for and the request settings it applies, as the composer saves them
// (`{ model, ...settings }`, src/data/compose.ts). Shared presets have the same shape.
import type { JSONValue } from "studio-web/types";

import type { Field } from "@/ui/types";

import {
  choiceField,
  type Data,
  type KindForm,
  list,
  numberField,
  object,
  type Setter,
  text,
  textField,
} from "./fields";
import { imagesField } from "./media";

/** A LoRA entry as stored: its name, an optional strength and any keys this form does not know. */
type Lora = Data & { name: string };

const lorasOf = (data: Data): Lora[] =>
  list(data.loras).flatMap((each) => {
    const lora = object(each);
    return typeof lora.name === "string" ? [{ ...lora, name: lora.name }] : [];
  });

/** Radiance applies a LoRA at full strength when the entry names none. */
const DEFAULT_STRENGTH = 1;

function loraFields(data: Data, set: Setter, available: string[]): Field[] {
  const loras = lorasOf(data);
  const save = (next: Lora[]) => set({ loras: next.length ? (next as JSONValue) : undefined });
  const chosen = new Set(loras.map((lora) => lora.name));
  return [
    ...loras.map((lora, index): Field => {
      const strength = typeof lora.strength === "number" ? lora.strength : undefined;
      return {
        format: (value) => (strength === undefined ? "Default" : value.toFixed(2)),
        id: `lora-${lora.name}`,
        kind: "number",
        label: lora.name,
        max: 2,
        min: 0,
        onChange: (next) =>
          save(loras.map((each, at) => (at === index ? { ...each, strength: next } : each))),
        step: 0.05,
        style: "slider",
        value: strength ?? DEFAULT_STRENGTH,
      };
    }),
    {
      actions: [
        ...available
          .filter((name) => !chosen.has(name))
          .map((name) => ({
            icon: "lora" as const,
            key: name,
            onPress: () => save([...loras, { name }]),
            title: name,
          })),
        ...loras.map((lora) => ({
          destructive: true,
          icon: "trash" as const,
          key: `remove-${lora.name}`,
          onPress: () => save(loras.filter((each) => each.name !== lora.name)),
          title: `Remove ${lora.name}`,
        })),
      ],
      id: "loras-menu",
      kind: "menu",
      label: "Change LoRAs",
    },
  ];
}

export const presetForm: KindForm = {
  needs: ["images", "loras", "models"],
  keys: [
    "background",
    "guidance_scale",
    "loras",
    "model",
    "n",
    "negative_prompt",
    "num_inference_steps",
    "prompt",
    "quality",
    "referenceIds",
    "sampler",
    "seconds",
    "seed",
    "size",
  ],
  sections: (data, set, context) => {
    const model = text(data.model);
    return [
      {
        fields: [choiceField(data, set, "model", "Model", context.models, "Choose a Model")],
        footer: "A preset applies to this model only.",
        id: "model",
      },
      {
        fields: [
          textField(data, set, "prompt", "Prompt", "Keep the composer's prompt", true),
          textField(data, set, "negative_prompt", "Negative Prompt", "Nothing to avoid", true),
        ],
        id: "prompt",
        title: "Prompt",
      },
      {
        fields: [
          textField(data, set, "size", "Size", "Default"),
          numberField(data, set, "n", "Images"),
          numberField(data, set, "seconds", "Seconds"),
          numberField(data, set, "num_inference_steps", "Steps"),
          numberField(data, set, "guidance_scale", "Guidance"),
          textField(data, set, "sampler", "Sampler", "Default"),
          numberField(data, set, "seed", "Seed"),
          textField(data, set, "quality", "Quality", "Default"),
          choiceField(data, set, "background", "Background", [
            { label: "Auto", value: "auto" },
            { label: "Transparent", value: "transparent" },
          ]),
        ],
        footer: "Empty fields keep the model's defaults.",
        id: "settings",
        title: "Settings",
      },
      {
        fields: loraFields(data, set, model ? context.loras : []),
        footer: model ? undefined : "Choose a model to add its LoRAs.",
        id: "loras",
        title: "LoRAs",
      },
      {
        fields: [imagesField(data, set, context, "referenceIds", "References", 4)],
        id: "references",
        title: "References",
      },
    ];
  },
};
