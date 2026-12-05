// The rows of one group: its name, the features it grants and the models its members may use.
import { FEATURES, type Group } from "@/data/admin";
import type { Field } from "@/ui/types";

export const blank: Group = { allModels: false, features: {}, id: "", models: [], name: "" };

export function groupFields(
  group: Group,
  change: (patch: Partial<Group>) => void,
  models: string[],
): Field[] {
  const granted = group.models ?? [];
  const toggle = (model: string, on: boolean) =>
    change({ models: on ? [...granted, model] : granted.filter((each) => each !== model) });
  return [
    {
      id: "name",
      kind: "text",
      label: "Name",
      onChange: (name) => change({ name }),
      placeholder: "Group name",
      value: group.name,
    },
    ...FEATURES.map(([key, label]): Field => ({
      id: `feature-${key}`,
      kind: "toggle",
      label,
      onChange: (on) => change({ features: { ...group.features, [key]: on } }),
      value: group.features?.[key] === true,
    })),
    {
      id: "all-models",
      kind: "toggle",
      label: "All Models",
      onChange: (allModels) => change({ allModels }),
      value: group.allModels,
    },
    ...(group.allModels
      ? []
      : [...new Set([...models, ...granted])].map((model): Field => ({
          id: `model-${model}`,
          kind: "toggle",
          label: model,
          onChange: (on) => toggle(model, on),
          value: granted.includes(model),
        }))),
  ];
}
