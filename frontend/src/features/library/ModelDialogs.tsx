import { Alert, Button, Input, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import {
  type LibraryEntry,
  dataOf,
  textOf,
  useAllEntries,
  useDeleteEntry,
  useSaveEntry,
} from "./entries";
import { makes } from "./ModelFields";
import { useLibraryModels, useModelNames } from "./useModelNames";

/** A model's guide: its guide binding for every task, saved under the model's ID. */
export function GuideDialog({
  model,
  binding,
  close,
}: {
  model: string;
  binding?: LibraryEntry;
  close: () => void;
}) {
  const guides = useAllEntries("guides");
  const name = useModelNames()(model);
  const current = textOf(dataOf(binding).guide);
  const [guide, setGuide] = useState<string | null>(current || null);
  const save = useSaveEntry();
  const remove = useDeleteEntry();
  const error = save.error || remove.error;
  const pending = save.isPending || remove.isPending;
  const submit = () => {
    if (!guide && binding) remove.mutate(binding, { onSuccess: close });
    else if (guide)
      save.mutate(
        {
          data: { guide, model },
          description: "",
          id: model,
          kind: "guide-bindings",
          name,
          uncensored: guides.items.find(({ id }) => id === guide)?.uncensored ?? false,
          version: binding?.version ?? 0,
        },
        { onSuccess: close },
      );
  };
  return (
    <PhoneModal opened onClose={close} title={`${name} Guide`}>
      <Stack gap="md">
        {error && <Alert color="red">{error.message}</Alert>}
        <Select
          aria-label="Guide"
          description="The guide prompt writers follow for this model."
          placeholder="No Guide"
          clearable
          searchable
          data={guides.items.map(({ id, name: guideName }) => ({
            value: id,
            label: guideName || id,
          }))}
          value={guide}
          onChange={setGuide}
        />
        <DialogFooter pending={pending} onCancel={close}>
          <Button disabled={pending || (guide ?? "") === current} onClick={submit}>
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}

/** Drafts a Radiance model record from a legacy profile, for an administrator to approve. */
export function DraftModelDialog({ profile, close }: { profile: LibraryEntry; close: () => void }) {
  const { rows } = useLibraryModels();
  const [model, setModel] = useState<string | null>(null);
  const [kind, setKind] = useState("image");
  const draft = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("POST /api/plugins/library/imports/profiles/{id}/draft", {
        body: { kind, model: model ?? "" },
        params: { id: profile.id },
      }),
    onSuccess: close,
  });
  return (
    <PhoneModal opened onClose={close} title="Draft Model">
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          Drafts {profile.name || profile.id}'s name and description onto a Radiance model. The
          draft waits in Models for approval.
        </Text>
        {draft.error && <Alert color="red">{draft.error.message}</Alert>}
        <Select
          label="Radiance Model"
          searchable
          data={rows.map(({ id }) => id)}
          value={model}
          onChange={setModel}
        />
        <Input.Wrapper label="Makes">
          <SegmentedControl
            fullWidth
            aria-label="Makes"
            data={makes}
            value={kind}
            onChange={setKind}
          />
        </Input.Wrapper>
        <DialogFooter pending={draft.isPending} onCancel={close}>
          <Button disabled={!model || draft.isPending} onClick={() => draft.mutate()}>
            Draft
          </Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}
