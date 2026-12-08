import { Button, NumberInput, Stack, Switch, TagsInput, TextInput } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import type { LibraryFleetModel } from "studio-web/library";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";

/** What the dialog edits: an entry already in Radiance's fleet file, or a model file to add. */
export type FleetEdit = { version: string } & (
  | { entry: LibraryFleetModel }
  | { file: { name: string; path: string } }
);

/**
 * Edit Radiance… and Add to Radiance…: the keys of a fleet entry Studio may change. Radiance checks
 * and reloads the file on Save, and a refusal leaves it as it was.
 */
export function FleetModelDialog({ edit, onClose }: { edit?: FleetEdit; onClose: () => void }) {
  const adding = !!edit && "file" in edit;
  return (
    <PhoneModal
      opened={!!edit}
      onClose={onClose}
      title={adding ? "Add to Radiance" : "Edit Radiance"}
    >
      {edit && <FleetModelForm edit={edit} onClose={onClose} />}
    </PhoneModal>
  );
}

const stem = (name: string) => name.replace(/\.[^.]+$/, "");

function FleetModelForm({ edit, onClose }: { edit: FleetEdit; onClose: () => void }) {
  const entry = "entry" in edit ? edit.entry : undefined;
  const [name, setName] = useState(entry?.name ?? ("file" in edit ? stem(edit.file.name) : ""));
  const [tp, setTp] = useState<number | string>(entry?.tp ?? 1);
  const [aliases, setAliases] = useState(entry?.aliases ?? []);
  const [priority, setPriority] = useState<number | string>(entry?.priority ?? "");
  const [pin, setPin] = useState(entry?.pin ?? false);
  const [loraDir, setLoraDir] = useState(entry?.loraDir);
  const [maxLoras, setMaxLoras] = useState<number | string>(entry?.maxLoras ?? "");
  const number = (value: number | string) => (typeof value === "number" ? value : undefined);
  // A pool's members and the state Radiance reports aren't the file's to change.
  const { pool: _pool, state: _state, ...kept } = entry ?? { name: "" };
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("PUT /api/plugins/library/fleet/models/{name}", {
        params: { name: name.trim() },
        body: {
          ...kept,
          version: edit.version,
          name: name.trim(),
          ...("file" in edit && { model: edit.file.path, tp: number(tp) }),
          aliases: aliases.length ? aliases : undefined,
          loraDir: loraDir?.trim(),
          maxLoras: number(maxLoras),
          pin: pin || undefined,
          priority: number(priority),
        },
      }),
    onSuccess: onClose,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) save.mutate();
      }}
    >
      <Stack>
        <TextInput
          label="Model ID"
          description="The name requests use for this model."
          data-autofocus
          disabled={!!entry}
          value={name}
          error={save.error?.message}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        {!entry && (
          <NumberInput
            label="Cards"
            description="How many cards the model spans."
            min={1}
            max={64}
            value={tp}
            onChange={setTp}
          />
        )}
        <TagsInput
          label="Aliases"
          description="Other names requests may use, such as chat/name."
          value={aliases}
          onChange={setAliases}
        />
        <NumberInput
          label="Priority"
          description="Higher keeps the model resident over others."
          value={priority}
          onChange={setPriority}
        />
        <NumberInput
          label="LoRA Slots"
          description="How many LoRAs a request may stack."
          min={0}
          value={maxLoras}
          onChange={setMaxLoras}
        />
        <TextInput
          label="LoRA Folder"
          description="Leave unset for the fleet's default; empty turns LoRAs off."
          value={loraDir ?? ""}
          onChange={(event) => setLoraDir(event.currentTarget.value)}
        />
        <Switch
          label="Pin"
          description="Never evict it for another model."
          checked={pin}
          onChange={(event) => setPin(event.currentTarget.checked)}
        />
        <DialogFooter pending={save.isPending} onCancel={onClose}>
          <Button type="submit" disabled={!name.trim() || save.isPending}>
            {entry ? "Save" : "Add"}
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}
