import { Button, Modal, Stack, TextInput } from "@mantine/core";
import { useId, useState } from "react";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { closeWhenTop } from "../../ui/popupClicks";

/** A record's one-field name dialog: Save View, Rename View, New Collection. */
export function NameDialog({
  opened,
  title,
  noun,
  action = "Save",
  initial,
  pending,
  error,
  taken,
  onSave,
  onClose,
}: {
  opened: boolean;
  title: string;
  /** What the name belongs to, for the error when another one has it. */
  noun: string;
  action?: string;
  initial: string;
  pending: boolean;
  error?: string;
  taken: (name: string) => boolean;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(initial);
  const trimmed = name.trim();
  const duplicate = Boolean(trimmed) && taken(trimmed);
  const submit = () => {
    if (trimmed && !duplicate && !pending) onSave(trimmed);
  };
  return (
    <Modal id={id} opened={opened} onClose={closeWhenTop(id, onClose)} title={title}>
      <Stack gap="md">
        <TextInput
          aria-label="Name"
          data-autofocus
          maxLength={80}
          value={name}
          error={(duplicate && `A ${noun} has this name`) || error}
          onChange={(event) => setName(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
          }}
        />
        <DialogFooter onCancel={onClose} pending={pending}>
          <Button disabled={!trimmed || duplicate || pending} onClick={submit}>
            {action}
          </Button>
        </DialogFooter>
      </Stack>
    </Modal>
  );
}
