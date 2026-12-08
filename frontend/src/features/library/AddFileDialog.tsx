import { Button, Input, SegmentedControl, Stack, TextInput } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import type { AgentDownload } from "studio-web/library";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";

/** studio-agent's folders as Studio names them. */
export const folders: Record<string, string> = { loras: "LoRAs", models: "Models" };

/** Downloads an HTTPS link, such as a Hugging Face or Civitai one, into the models or LoRA folder beside Radiance. */
export function AddFileDialog({
  opened,
  onClose,
  onStarted,
}: {
  opened: boolean;
  onClose: () => void;
  onStarted: (download: AgentDownload) => void;
}) {
  return (
    <PhoneModal opened={opened} onClose={onClose} title="Add File">
      {opened && <AddFileForm onClose={onClose} onStarted={onStarted} />}
    </PhoneModal>
  );
}

function AddFileForm({
  onClose,
  onStarted,
}: {
  onClose: () => void;
  onStarted: (download: AgentDownload) => void;
}) {
  const [url, setUrl] = useState("");
  const [directory, setDirectory] = useState("loras");
  const [name, setName] = useState("");
  const add = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("POST /api/plugins/library/files", {
        body: { directory, url: url.trim(), ...(name.trim() && { name: name.trim() }) },
      }),
    onSuccess: (download) => {
      onStarted(download);
      onClose();
    },
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (url.trim()) add.mutate();
      }}
    >
      <Stack>
        <TextInput
          label="Link"
          description="A Hugging Face, Civitai or other HTTPS download link."
          data-autofocus
          value={url}
          error={add.error?.message}
          onChange={(event) => setUrl(event.currentTarget.value)}
        />
        <Input.Wrapper label="Folder">
          <SegmentedControl
            aria-label="Folder"
            fullWidth
            value={directory}
            onChange={setDirectory}
            data={Object.entries(folders)
              .map(([value, label]) => ({ label, value }))
              .sort((a, b) => a.label.localeCompare(b.label))}
          />
        </Input.Wrapper>
        <TextInput
          label="File Name"
          description="Leave empty to keep the link's file name."
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <DialogFooter pending={add.isPending} onCancel={onClose}>
          <Button type="submit" disabled={!url.trim() || add.isPending}>
            Download
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}
