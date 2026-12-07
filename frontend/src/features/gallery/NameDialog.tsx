import { Button, FocusTrap, Stack, TextInput } from "@mantine/core";
import { useId, useState } from "react";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { usePhone } from "../../ui/usePhone";

/** A record's one-field name dialog: Save View, Rename View, New Collection, Save as Preset. */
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
  const phone = usePhone();
  const [name, setName] = useState(initial);
  const trimmed = name.trim();
  const duplicate = Boolean(trimmed) && taken(trimmed);
  const submit = () => {
    if (trimmed && !duplicate && !pending) onSave(trimmed);
  };
  return (
    <PhoneModal id={id} opened={opened} onClose={closeWhenTop(id, onClose)} title={title}>
      {/* Phones keep the keyboard down until the field is tapped. */}
      {phone && <FocusTrap.InitialFocus />}
      <Stack gap="md">
        <TextInput
          aria-label="Name"
          data-autofocus={!phone || undefined}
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
    </PhoneModal>
  );
}
