// Groups: which models and features their members get, the group new accounts join, and which
// models count as uncensored. Each group saves on its own; the default group and model policy
// apply at once.
import { useState } from "react";

import {
  FEATURES,
  type Group,
  useAdminState,
  useDefaultGroup,
  useDeleteGroup,
  useModelPolicy,
  useSaveGroup,
} from "@/data/admin";
import { useModels } from "@/data/library";
import { confirm } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import type { Field, FormSection } from "@/ui/types";

const blank: Group = { allModels: false, features: {}, id: "", models: [], name: "" };

function groupFields(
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

export function AdminGroups() {
  const state = useAdminState(true);
  const models = useModels().rows.map((row) => row.id);
  const save = useSaveGroup();
  const remove = useDeleteGroup();
  const setDefault = useDefaultGroup();
  const [drafts, setDrafts] = useState<Record<string, Partial<Group>>>({});
  const groups = state.data?.groups ?? [];
  const edit = (key: string) => (patch: Partial<Group>) =>
    setDrafts((previous) => ({ ...previous, [key]: { ...previous[key], ...patch } }));
  const submit = (key: string, group: Group) =>
    save.mutate(group, {
      onSuccess: () => setDrafts(({ [key]: _, ...rest }) => rest),
    });

  const sections: FormSection[] = groups.map((saved) => {
    const group = { ...saved, ...drafts[saved.id] };
    return {
      fields: [
        ...groupFields(group, edit(saved.id), models),
        ...(drafts[saved.id]
          ? [
              {
                action: { key: "save", onPress: () => submit(saved.id, group), title: "Save" },
                id: "save",
                kind: "button" as const,
              },
            ]
          : []),
        {
          action: {
            destructive: true,
            key: "delete",
            onPress: async () => {
              const message = "Studio refuses while it has members or is the default.";
              if (await confirm({ confirm: "Delete", message, title: `Delete ${saved.name}` }))
                remove.mutate(saved.id);
            },
            title: "Delete Group",
          },
          id: "delete",
          kind: "button",
        },
      ],
      id: saved.id,
      title: saved.name,
    };
  });
  const fresh = { ...blank, ...drafts.new };

  return (
    <FormView
      sections={[
        {
          fields: [
            {
              id: "default",
              kind: "choice",
              label: "New Accounts Join",
              onChange: (id) => setDefault.mutate(id),
              options: groups.map((group) => ({ label: group.name, value: group.id })),
              style: "menu",
              value: state.data?.defaultGroup ?? "",
            },
          ],
          footer: state.isError ? "Groups could not load." : undefined,
          id: "default",
        },
        ...sections,
        {
          fields: [
            ...groupFields(fresh, edit("new"), models),
            {
              action: {
                icon: "add",
                key: "create",
                onPress: () => submit("new", fresh),
                title: "Add Group",
              },
              id: "create",
              kind: "button",
            },
          ],
          id: "new",
          title: "New Group",
        },
      ]}
    />
  );
}

/** Models only accounts with Uncensored Models may use or see. */
export function AdminModelPolicy() {
  const state = useAdminState(true);
  const models = useModels().rows.map((row) => row.id);
  const policy = useModelPolicy();
  const restricted = state.data?.restrictedModels ?? [];
  return (
    <FormView
      sections={[
        {
          fields: [...new Set([...models, ...restricted])].map((model): Field => ({
            id: model,
            kind: "toggle",
            label: model,
            onChange: (uncensored) => policy.mutate({ model, uncensored }),
            value: restricted.includes(model),
          })),
          footer: "Uncensored models appear only to accounts whose group grants Uncensored Models.",
          id: "policy",
          title: "Uncensored",
        },
      ]}
    />
  );
}
