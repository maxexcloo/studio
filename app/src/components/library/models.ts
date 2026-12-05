// A model record: what Radiance's model makes and the request defaults Studio applies to it. The
// backend accepts exactly these default keys (internal/plugins/library/entries.go).
import type { Field } from "@/ui/types";

import {
  choiceField,
  type KindForm,
  merged,
  numberField,
  object,
  type Setter,
  text,
  textField,
} from "./fields";

const KINDS = [
  { label: "Image", value: "image" },
  { label: "Video", value: "video" },
  { label: "Chat", value: "chat" },
];

export const modelForm: KindForm = {
  initial: { defaults: {}, kind: "image" },
  keys: ["defaults", "kind", "legacyProfile"],
  sections: (data, set) => {
    const kind = text(data.kind) || "image";
    const defaults = object(data.defaults);
    const put: Setter = (patch) => set({ defaults: merged(defaults, patch) });
    const fields: Field[] = [
      textField(defaults, put, "size", "Size", "1024x1024"),
      numberField(defaults, put, "num_inference_steps", "Steps"),
      ...(kind === "image" ? [numberField(defaults, put, "n", "Images")] : []),
      ...(kind === "video" ? [numberField(defaults, put, "seconds", "Seconds")] : []),
      numberField(defaults, put, "guidance_scale", "Guidance"),
      numberField(defaults, put, "true_cfg_scale", "True CFG"),
      textField(defaults, put, "sampler", "Sampler", "Default"),
      textField(defaults, put, "scheduler", "Scheduler", "Default"),
      numberField(defaults, put, "seed", "Seed"),
      ...(kind === "image"
        ? [
            choiceField(defaults, put, "output_format", "Format", [
              { label: "PNG", value: "png" },
              { label: "JPEG", value: "jpeg" },
              { label: "WebP", value: "webp" },
            ]),
            textField(defaults, put, "quality", "Quality", "Default"),
            choiceField(defaults, put, "background", "Background", [
              { label: "Auto", value: "auto" },
              { label: "Opaque", value: "opaque" },
              { label: "Transparent", value: "transparent" },
            ]),
          ]
        : []),
      textField(defaults, put, "negative_prompt", "Negative Prompt", "Nothing to avoid", true),
    ];
    return [
      {
        fields: [
          {
            id: "kind",
            kind: "choice",
            label: "Makes",
            onChange: (value) => set({ kind: value }),
            options: KINDS,
            style: "segmented",
            value: kind,
          },
        ],
        id: "kind",
      },
      {
        fields: kind === "chat" ? [] : fields,
        footer:
          kind === "chat"
            ? "Chat models take no generation defaults."
            : "Empty fields leave Radiance's own default in place.",
        id: "defaults",
        title: "Defaults",
      },
      ...(text(data.legacyProfile)
        ? [
            {
              fields: [
                {
                  id: "legacy",
                  kind: "value" as const,
                  label: "Legacy Profile",
                  value: text(data.legacyProfile),
                },
              ],
              id: "legacy",
            },
          ]
        : []),
    ];
  },
};
