import { Alert, Button, Select, Stack } from "@mantine/core";
import { useState } from "react";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { useModelName } from "../generation/composer/models";
import {
  type LibraryEntry,
  dataOf,
  textOf,
  useAllEntries,
  useDeleteEntry,
  useSaveEntry,
} from "./entries";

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
  const name = useModelName()(model);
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
