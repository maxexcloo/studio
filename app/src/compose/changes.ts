// The composer's Changes section: ask the assistant for a change in plain words, see what the last
// change did and undo it, or go back to the model's defaults.
import type { JSONValue } from "studio-web/types";

import { resetSettings } from "@/state/compose";
import { type LastChange, undoLastChange } from "@/state/undo";
import type { Field } from "@/ui/types";

const LABELS: Record<string, string> = {
  background: "Background",
  guidance_scale: "Guidance",
  loras: "LoRAs",
  n: "Count",
  negative_prompt: "Negative Prompt",
  num_inference_steps: "Steps",
  prompt: "Prompt",
  quality: "Quality",
  sampler: "Sampler",
  seconds: "Length",
  seed: "Seed",
  size: "Size",
};

/** "Steps 30, Seed 42 and Prompt", naming short values and leaving long ones as their label. */
export function describePatch(patch: Record<string, JSONValue>) {
  const parts = Object.entries(patch).map(([key, value]) => {
    const label = LABELS[key] ?? key;
    const shown = typeof value === "number" || (typeof value === "string" && value.length <= 16);
    return shown ? `${label} ${String(value)}` : label;
  });
  if (parts.length === 0) return "Nothing changed";
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

type Context = {
  askText: string;
  busy: boolean;
  change?: (text: string) => void;
  last: LastChange | null;
  setAskText: (text: string) => void;
};

export function changeFields({ askText, busy, change, last, setAskText }: Context): Field[] {
  const fields: Field[] = [];
  if (change)
    fields.push(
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
          disabled: busy || !askText.trim(),
          icon: "ai",
          key: "apply",
          onPress: () => {
            change(askText.trim());
            setAskText("");
          },
          title: "Apply Change",
        },
        id: "apply",
        kind: "button",
      },
    );
  if (last)
    fields.push({
      action: { icon: "undo", key: "undo", onPress: undoLastChange, title: "Undo" },
      description: last.summary,
      id: "undo",
      kind: "button",
      label: "Last Change",
    });
  fields.push({
    action: {
      icon: "retry",
      key: "reset",
      onPress: resetSettings,
      title: "Reset to Model Defaults",
    },
    id: "reset",
    kind: "button",
  });
  return fields;
}
