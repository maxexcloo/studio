// Prompt-writing records: styles, guides, templates and instructions each carry the instruction the
// assistant follows. Styles also keep legacy's menu placement (shared/suggestions.ts PromptStyle).
import { choiceField, type KindForm, list, text, textField, toggleField } from "./fields";

export const instructionForm: KindForm = {
  keys: ["instruction"],
  sections: (data, set) => [
    {
      fields: [
        textField(data, set, "instruction", "Instruction", "What the writer should do", true),
      ],
      footer: "Written for the text model, in American English.",
      id: "instruction",
    },
  ],
};

const ACTIONS = [
  { label: "Edit", value: "edit" },
  { label: "Recreate", value: "recreate" },
];

export const styleForm: KindForm = {
  keys: ["actions", "enabled", "instruction", "kind", "label", "modifier"],
  sections: (data, set, context) => {
    const menu = text(data.kind);
    const actions = list(data.actions).map(String);
    return [
      ...instructionForm.sections(data, set, context),
      {
        fields: [
          textField(data, set, "label", "Menu Label", "The record's name"),
          choiceField(
            data,
            set,
            "kind",
            "Menu",
            [
              { label: "Improve Prompt", value: "improve" },
              { label: "Animate", value: "animate" },
              { label: "Change", value: "change" },
            ],
            "None",
          ),
          ...(menu === "change"
            ? ACTIONS.map(({ label, value }) => ({
                id: `action-${value}`,
                kind: "toggle" as const,
                label: `Offer for ${label}`,
                onChange: (on: boolean) => {
                  const next = on
                    ? [...actions.filter((each) => each !== value), value]
                    : actions.filter((each) => each !== value);
                  set({ actions: next.length ? next : undefined });
                },
                value: actions.includes(value),
              }))
            : []),
          ...(menu === "animate"
            ? [toggleField(data, set, "modifier", "Modifier", "Applied on top of a chosen theme")]
            : []),
          {
            id: "enabled",
            kind: "toggle" as const,
            label: "Enabled",
            onChange: (on: boolean) => set({ enabled: on ? undefined : false }),
            value: data.enabled !== false,
          },
        ],
        id: "menu",
        title: "Menu",
      },
    ];
  },
};
