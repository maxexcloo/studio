import { Alert, Button, Stack, TextInput } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { MediaItem } from "../../../../shared/media";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { usePresets } from "../generation/PresetPicker";
import { mediaTitle } from "./mediaLabels";
import { mediaDraft } from "./useMediaAction";

type ResultDialogProps = { item: MediaItem; onClose: () => void };

export function SaveResultPresetDialog({ item, onClose }: ResultDialogProps) {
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
    <PhoneModal
      title="Save as Preset"
      id="save-result-preset"
      opened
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
    </PhoneModal>
  );
}
