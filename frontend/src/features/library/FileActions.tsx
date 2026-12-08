import { Button, Menu, Stack, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import { libraryKeys } from "studio-web/library";

import { iconSizes } from "../../theme";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { useRadianceActions } from "./RadianceActions";

/** A file beside Radiance, with the SHA-256 its LoRA metadata records, if any. */
export type FileRow = { directory: string; name: string; path: string; sha256?: string };

/** Library › Files row actions for an installed file: Add to Radiance…, Rename…, Verify, Delete. */
export function useFileActions() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: libraryKeys.files });
  const radiance = useRadianceActions();
  const [renaming, setRenaming] = useState<FileRow>();
  const [deleting, setDeleting] = useState<FileRow>();
  const verify = useMutation({
    mutationFn: (file: FileRow) =>
      api.request("POST /api/plugins/library/checksums", {
        body: { directory: file.directory, name: file.name },
      }),
    onSuccess: ({ sha256 }, file) =>
      notifications.show({
        color: file.sha256 && file.sha256 !== sha256 ? "red" : undefined,
        message: file.sha256
          ? file.sha256 === sha256
            ? `${file.name} matches its source.`
            : `${file.name} doesn't match its source; download it again.`
          : `${file.name}: SHA-256 ${sha256}`,
      }),
  });
  const remove = useMutation({
    mutationFn: (file: FileRow) =>
      api.request("DELETE /api/plugins/library/files/{directory}/{name...}", {
        params: { directory: file.directory, name: file.name },
      }),
    onSuccess: () => {
      setDeleting(undefined);
      void refresh();
    },
  });
  const verifying = (file: FileRow) => verify.isPending && verify.variables?.path === file.path;

  const menu = (file: FileRow) => (
    <>
      {radiance.fileMenu(file)}
      <Menu.Item
        leftSection={<icons.rename size={iconSizes.md} />}
        onClick={() => setRenaming(file)}
      >
        Rename…
      </Menu.Item>
      <Menu.Item
        leftSection={<icons.accept size={iconSizes.md} />}
        disabled={verifying(file)}
        onClick={() => verify.mutate(file)}
      >
        {verifying(file) ? "Verifying" : "Verify"}
      </Menu.Item>
      <Menu.Item
        color="red"
        leftSection={<icons.delete size={iconSizes.md} />}
        onClick={() => setDeleting(file)}
      >
        Delete
      </Menu.Item>
    </>
  );

  const dialogs = (
    <>
      {radiance.dialogs}
      <PhoneModal opened={!!renaming} onClose={() => setRenaming(undefined)} title="File Name">
        {renaming && (
          <RenameForm
            file={renaming}
            onClose={() => setRenaming(undefined)}
            onRenamed={() => {
              setRenaming(undefined);
              void refresh();
            }}
          />
        )}
      </PhoneModal>
      <ConfirmDialog
        opened={!!deleting}
        title="Delete File"
        action="Delete"
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
        onClose={() => setDeleting(undefined)}
      >
        Radiance can no longer load {deleting?.name} once it's deleted.
      </ConfirmDialog>
    </>
  );
  return { dialogs, menu };
}

/** Renames a file or moves a LoRA into a folder, keeping its metadata with it. */
function RenameForm({
  file,
  onClose,
  onRenamed,
}: {
  file: FileRow;
  onClose: () => void;
  onRenamed: () => void;
}) {
  const [name, setName] = useState(file.name);
  const rename = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("PATCH /api/plugins/library/files/{directory}/{name...}", {
        params: { directory: file.directory, name: file.name },
        body: { name: name.trim() },
      }),
    onSuccess: onRenamed,
  });
  const changed = name.trim() && name.trim() !== file.name;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (changed) rename.mutate();
      }}
    >
      <Stack>
        <TextInput
          aria-label="File Name"
          description={
            file.directory === "loras" ? "A LoRA may sit in one folder, as folder/name." : undefined
          }
          data-autofocus
          value={name}
          error={rename.error?.message}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <DialogFooter pending={rename.isPending} onCancel={onClose}>
          <Button type="submit" disabled={!changed || rename.isPending}>
            Rename
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}
