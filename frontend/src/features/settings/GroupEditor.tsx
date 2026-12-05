import {
  Alert,
  Button,
  Checkbox,
  MultiSelect,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import type { StoreGroup } from "studio-web/types";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { useProfiles } from "../generation/composer/models";

/** The group features an administrator grants (internal/httpapi/admin.go), A–Z by label. */
export const groupFeatures: [string, string, string][] = [
  ["cloudModels", "Cloud Models", "Every cloud-provider model"],
  ["dream", "Dream", "The Dream deck of drawn ideas"],
  ["loras", "LoRAs", "Style and subject adapters for compatible models"],
  ["characters", "People", "Save people and use them in Library and Composer"],
  [
    "promptAssistant",
    "Prompt Assistant",
    "Improve, Suggestions, prompt ideas and other written help",
  ],
  [
    "uncensoredModels",
    "Uncensored",
    "Models marked uncensored, and uncensored templates and Dream themes",
  ],
];

/** A new group starts with People, Dream and Prompt Assistant; Studio gives it an ID. */
const newGroup: StoreGroup = {
  allModels: false,
  features: { characters: true, dream: true, promptAssistant: true },
  id: "",
  models: [],
  name: "",
};

/** New Group and Edit Group: its name, the local models it may use and its permissions. */
export function GroupEditor({ group, onClose }: { group?: StoreGroup; onClose: () => void }) {
  const [draft, setDraft] = useState(group ?? newGroup);
  const change = (patch: Partial<StoreGroup>) => setDraft({ ...draft, ...patch });
  const local = useProfiles().profiles.filter((profile) => !profile.cloud);
  const ids = [...new Set([...local.map(({ id }) => id), ...(draft.models ?? [])])];
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      draft.id
        ? api.request("PUT /api/admin/groups/{group}", { body: draft, params: { group: draft.id } })
        : api.request("POST /api/admin/groups", { body: draft }),
    onSuccess: onClose,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Stack>
        <TextInput
          label="Name"
          required
          data-autofocus
          value={draft.name}
          onChange={(event) => change({ name: event.currentTarget.value })}
        />
        <Text size="sm" fw={500}>
          Model Access
        </Text>
        <Checkbox
          label="All Local Models"
          checked={draft.allModels}
          onChange={(event) => change({ allModels: event.currentTarget.checked })}
        />
        {!draft.allModels && (
          <MultiSelect
            label="Local Models"
            searchable
            data={ids.map((id) => ({
              value: id,
              label: local.find((profile) => profile.id === id)?.name ?? id,
            }))}
            value={draft.models ?? []}
            onChange={(models) => change({ models })}
          />
        )}
        <Text size="sm" fw={500}>
          Permissions
        </Text>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          {groupFeatures.map(([feature, label, description]) => (
            <Checkbox
              key={feature}
              label={label}
              description={description}
              checked={!!draft.features?.[feature]}
              onChange={(event) =>
                change({ features: { ...draft.features, [feature]: event.currentTarget.checked } })
              }
            />
          ))}
        </SimpleGrid>
        {save.error && <Alert color="red">{save.error.message}</Alert>}
        <DialogFooter pending={save.isPending} onCancel={onClose}>
          <Button type="submit" disabled={!draft.name.trim() || save.isPending}>
            {group ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}
