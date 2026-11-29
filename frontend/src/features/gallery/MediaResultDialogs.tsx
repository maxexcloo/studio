import { Alert, Button, Modal, Stack, TextInput } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { MediaItem } from "../../types";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { closeWhenTop } from "../../ui/popupClicks";
import { usePhone } from "../../ui/usePhone";
import { usePresets } from "../generation/PresetPicker";
import { mediaTitle } from "./mediaLabels";
import { mediaDraft } from "./useMediaAction";

type ResultDialogProps = { item: MediaItem; onClose: () => void };

export function SaveResultPresetDialog({ item, onClose }: ResultDialogProps) {
  const phone = usePhone();
  const client = useQueryClient();
  const presets = usePresets(false, true);
  const [title, setTitle] = useState(() => mediaTitle(item).slice(0, 120));
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: async () => {
      const { draft, profile } = await mediaDraft(item, "image", client);
      return presets.save({ title: title.trim(), input: draft.input, family: profile.family });
    },
    onSuccess: onClose,
  });
  return (
    <Modal
      title="Save as Preset"
      id="save-result-preset"
      opened
      fullScreen={phone}
      onClose={closeWhenTop("save-result-preset", onClose)}
    >
      <Stack
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim() && !save.isPending) save.mutate();
        }}
      >
        <TextInput
          aria-label="Preset Name"
          value={title}
          maxLength={120}
          onChange={(event) => setTitle(event.currentTarget.value)}
        />
        {save.error && <Alert color="red">{save.error.message}</Alert>}
        <DialogFooter onCancel={onClose}>
          <Button type="submit" disabled={!title.trim() || save.isPending}>
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </Modal>
  );
}
