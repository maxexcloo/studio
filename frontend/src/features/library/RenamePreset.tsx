import { Button, Modal, Stack, TextInput } from "@mantine/core";
import { useState } from "react";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { type Preset, usePresetChanges } from "../generation/composer/presetData";

/** Rename Preset: its title names the one field; Enter saves. */
export function RenamePreset({
  preset,
  presets,
  close,
}: {
  preset: Preset;
  presets: Preset[];
  close: () => void;
}) {
  const { put } = usePresetChanges();
  const [name, setName] = useState(preset.name);
  const taken = presets.some(
    (each) =>
      each.id !== preset.id && each.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase(),
  );
  const rename = () => {
    if (!name.trim() || taken || put.isPending) return;
    put.mutate({ ...preset, name: name.trim() }, { onSuccess: close });
  };
  return (
    <Modal opened onClose={() => !put.isPending && close()} title="Rename Preset">
      <Stack gap="md">
        <TextInput
          aria-label="Name"
          data-autofocus
          value={name}
          disabled={put.isPending}
          error={taken ? "A preset has this name" : put.error?.message}
          onChange={(event) => {
            put.reset();
            setName(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) rename();
          }}
        />
        <DialogFooter pending={put.isPending} onCancel={close}>
          <Button
            disabled={put.isPending || !name.trim() || taken || name.trim() === preset.name}
            onClick={rename}
          >
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </Modal>
  );
}
