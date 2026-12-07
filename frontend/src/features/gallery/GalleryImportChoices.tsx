import { Alert, Button, Stack, Text, TextInput } from "@mantine/core";
import { useState } from "react";

import { ActionMenuItems } from "../../ui/ActionMenu";
import { canReadClipboard, readClipboard } from "../../ui/clipboard";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { PhoneModal } from "../../ui/PhoneModal";
import { useCivitaiLink } from "../civitai/useCivitaiLink";
import { useRedditLink } from "../reddit/useRedditLink";
import type { useGalleryUpload } from "./GalleryImport";

type Upload = ReturnType<typeof useGalleryUpload>;

/** Import's menu: Civitai and Reddit to browse, the clipboard or a link, then files and folders. */
export function ImportChoices({
  upload,
  openLink,
  openFiles,
  openFolder,
}: {
  upload: Upload;
  openLink: () => void;
  openFiles: () => void;
  openFolder: () => void;
}) {
  const civitai = useCivitaiLink();
  const reddit = useRedditLink();
  const paste = () =>
    void readClipboard().then(({ files, text }) => {
      if (files.length) void upload.upload(files);
      else if (/^https?:\/\/\S+$/i.test(text)) upload.link.mutate(text, { onError: failure });
      else failure("The clipboard has no image or link.");
    }, failure);
  return (
    <ActionMenuItems
      groups={[
        [
          ...(civitai.available
            ? [
                {
                  id: "browse-civitai",
                  label: "Civitai…",
                  icon: icons.browse,
                  onClick: () => civitai.open("models"),
                },
              ]
            : []),
          ...(reddit.available
            ? [
                {
                  id: "browse-reddit",
                  label: "Reddit…",
                  icon: icons.browse,
                  onClick: () => reddit.open(),
                },
              ]
            : []),
        ],
        [
          ...(canReadClipboard()
            ? [{ id: "from-clipboard", label: "From Clipboard", icon: icons.paste, onClick: paste }]
            : []),
          { id: "from-url", label: "From URL…", icon: icons.link, onClick: openLink },
        ],
        [
          { id: "upload-files", label: "Upload Files…", icon: icons.upload, onClick: openFiles },
          {
            id: "upload-folder",
            label: "Upload Folder…",
            icon: icons.uploadFolder,
            onClick: openFolder,
          },
        ],
      ]}
    />
  );
}

/** Import From URL: a link saved to the account's private Uploads. */
export function ImportLinkDialog({ upload, close }: { upload: Upload; close: () => void }) {
  const reddit = useRedditLink();
  const [url, setUrl] = useState("");
  const closeImport = () => {
    if (!upload.link.isPending) close();
  };
  return (
    <PhoneModal
      opened
      onClose={closeImport}
      title="Import From URL"
      size="md"
      closeOnClickOutside={!upload.link.isPending}
      closeOnEscape={!upload.link.isPending}
      closeButtonProps={{ "aria-label": "Close", disabled: upload.link.isPending }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          upload.link.mutate(url, { onSuccess: close });
        }}
      >
        <Stack>
          <Text size="sm" c="dimmed">
            {reddit.available
              ? "Save an image or a video to your private Uploads, or open a Reddit post to import it."
              : "Save an image or a video to your private Uploads."}
          </Text>
          <TextInput
            aria-label="Link"
            placeholder="https://…"
            type="url"
            required
            data-autofocus
            value={url}
            onChange={(event) => setUrl(event.currentTarget.value)}
          />
          {upload.link.error && <Alert color="red">{upload.link.error.message}</Alert>}
          <DialogFooter onCancel={closeImport} pending={upload.link.isPending}>
            <Button type="submit" disabled={!url.trim() || upload.link.isPending}>
              Import
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </PhoneModal>
  );
}
