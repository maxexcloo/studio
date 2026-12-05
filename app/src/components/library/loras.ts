// A LoRA's catalogue entry, keyed by its Radiance adapter name: where it came from and how to use
// it, in legacy's catalogue fields (backend/lora/catalogue.ts). Civitai imports add their details.
import type { Field, FormSection } from "@/ui/types";

import {
  choiceField,
  type KindForm,
  merged,
  numberField,
  object,
  type Setter,
  text,
  textField,
  toggleField,
  wordsField,
} from "./fields";

export const loraForm: KindForm = {
  keys: [
    "base",
    "civitai",
    "guidance",
    "hidden",
    "negative",
    "note",
    "source",
    "tags",
    "triggers",
    "versionId",
  ],
  sections: (data, set) => {
    const civitai = object(data.civitai);
    const imported: Field[] = text(civitai.name)
      ? [
          { id: "civitai-name", kind: "value", label: "Civitai Model", value: text(civitai.name) },
          ...(text(civitai.type)
            ? [
                {
                  id: "civitai-type",
                  kind: "value" as const,
                  label: "Type",
                  value: text(civitai.type),
                },
              ]
            : []),
          ...(typeof data.versionId === "number" && data.versionId > 0
            ? [
                {
                  id: "version",
                  kind: "value" as const,
                  label: "Version",
                  value: String(data.versionId),
                },
              ]
            : []),
        ]
      : [];
    return [
      {
        fields: [
          textField(data, set, "source", "Source", "https://"),
          textField(data, set, "base", "Base Model", "What it was trained on"),
          ...imported,
        ],
        id: "source",
        title: "Source",
      },
      {
        fields: [
          wordsField(data, set, "triggers", "Trigger Words"),
          wordsField(data, set, "tags", "Tags"),
          textField(data, set, "guidance", "Usage", "How to prompt with it", true),
          textField(data, set, "negative", "Negative Prompt", "Nothing to avoid", true),
          textField(data, set, "note", "Note", "", true),
          toggleField(data, set, "hidden", "Hidden", "Leave it out of the LoRA menu"),
        ],
        id: "use",
        title: "Use",
      },
    ];
  },
};

// Studio Models (`profiles`) hold legacy ComfyUI profiles and Civitai checkpoints. The legacy
// Studio block is a form; the ComfyUI graph is free JSON in the backend, so it stays under Other
// Fields.
export const profileForm: KindForm = {
  keys: ["source", "studio", "versionId"],
  sections: (data, set) => {
    const studio = object(data.studio);
    const defaults = object(studio.defaults);
    const put: Setter = (patch) => set({ studio: merged(studio, patch) });
    const putDefault: Setter = (patch) => put({ defaults: merged(defaults, patch) });
    const sections: FormSection[] = [];
    if (text(data.source))
      sections.push({
        fields: [{ id: "source", kind: "value", label: "Source", value: text(data.source) }],
        id: "source",
      });
    if (data.studio !== undefined)
      sections.push({
        fields: [
          choiceField(studio, put, "kind", "Makes", [
            { label: "Image", value: "image" },
            { label: "Video", value: "video" },
          ]),
          numberField(defaults, putDefault, "width", "Width"),
          numberField(defaults, putDefault, "height", "Height"),
          numberField(defaults, putDefault, "steps", "Steps"),
          numberField(defaults, putDefault, "count", "Images"),
          textField(defaults, putDefault, "negative", "Negative Prompt", "Nothing to avoid", true),
        ],
        id: "studio",
        title: "Legacy Profile",
      });
    return sections;
  },
};
