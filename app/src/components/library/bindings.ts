// A guide binding: which guide applies when writing prompts for a model, optionally for one task.
import { choiceField, type KindForm, textField } from "./fields";

export const bindingForm: KindForm = {
  needs: ["guides", "models"],
  keys: ["guide", "model", "task"],
  sections: (data, set, context) => [
    {
      fields: [
        choiceField(data, set, "guide", "Guide", context.guides, "Choose a Guide"),
        choiceField(data, set, "model", "Model", context.models, "Choose a Model"),
        textField(data, set, "task", "Task", "Every task"),
      ],
      footer: "Leave Task empty to apply the guide to every prompting task.",
      id: "binding",
    },
  ],
};
