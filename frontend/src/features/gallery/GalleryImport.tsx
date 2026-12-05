import { Alert, Button, Menu, Stack, Text, TextInput } from "@mantine/core";
import { useFileDialog } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";

import { mediaMimes } from "../../../shared/media";
import { plural } from "../../../shared/plural";
import { menuWidth } from "../../theme";
import { ActionMenuItems } from "../../ui/ActionBar";
import { canReadClipboard, readClipboard } from "../../ui/clipboard";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { PhoneModal } from "../../ui/PhoneModal";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { usePhone } from "../../ui/usePhone";
import { useCivitaiLink } from "../civitai/useCivitaiLink";
import { chipProps } from "../generation/chip";
import { useRedditLink } from "../reddit/useRedditLink";

/** Every file a drop holds, walking into dropped folders; call it inside the drop handler. */
export async function droppedFiles(data: DataTransfer): Promise<File[]> {
  // Entries must be taken before the handler returns; the walk itself can wait.
  const entries = [...data.items].flatMap((item) => item.webkitGetAsEntry?.() || []);
  if (!entries.length) return [...data.files];
  return (await Promise.all(entries.map(entryFiles))).flat();
}

async function entryFiles(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile)
    return [
      await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      ),
    ];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  // A folder lists its entries in batches, ending with an empty one.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (!batch.length) break;
    children.push(...batch);
  }
  return (await Promise.all(children.map(entryFiles))).flat();
}

const redditPost = /^https?:\/\/(?:[\w-]+\.)?(?:reddit\.com|redd\.it)\//i;

/** Saves every image and video of a Reddit post, reporting any it couldn't. */
async function importRedditPost(url: string) {
  const post = await api.request("GET /api/plugins/reddit/resolve", { query: { url } });
  const media = post.media ?? [];
  const results = await Promise.allSettled(
    media.map((_, index) =>
      api.request("POST /api/plugins/reddit/posts/{id}/import", {
        params: { id: post.id },
        body: { index },
      }),
    ),
  );
  const failed = results.flatMap((result) =>
    result.status === "rejected" ? [(result.reason as Error).message] : [],
  );
  if (failed.length === media.length) throw new Error(`Nothing was imported. ${failed[0]}`);
  if (failed.length)
    throw new Error(
      `${plural(media.length - failed.length, "item")} added to Uploads. ${failed[0]}`,
    );
}

/**
 * Uploads each supported image and video in turn to the account's Uploads, reporting failures or
 * skipped files, and imports links: a Reddit post's media where the Reddit plugin runs, else the
 * image or video linked. `onUploaded` hears when at least one arrived; the gallery shows it
 * through its event.
 */
export function useGalleryUpload(onUploaded: () => void) {
  const [uploading, setUploading] = useState(false);
  const reddit = useRedditLink().available;
  const link = useMutation({
    meta: { inlineError: true },
    mutationFn: async (url: string) => {
      const trimmed = url.trim();
      if (reddit && redditPost.test(trimmed)) await importRedditPost(trimmed);
      else await api.request("POST /api/media/import/url", { body: { url: trimmed } });
    },
    onSuccess: onUploaded,
  });
  async function upload(files: File[]) {
    const chosen = files.filter((file) => mediaMimes.includes(file.type));
    const skipped = files.length - chosen.length;
    if (!chosen.length) {
      failure("Choose PNG, JPEG or WebP images, or MP4 or WebM videos.");
      return;
    }
    setUploading(true);
    const failed: string[] = [];
    for (const file of chosen) {
      const form = new FormData();
      form.append("file", file, file.name);
      const name = file.webkitRelativePath || file.name;
      await api.request("POST /api/media/import", { body: form }).then(
        (results) => {
          const refused = results?.find((result) => result.error);
          if (refused) failed.push(`${name}: ${refused.error}`);
        },
        (error: Error) => failed.push(`${name}: ${error.message}`),
      );
    }
    setUploading(false);
    const uploaded = chosen.length - failed.length;
    const summary = [
      uploaded ? `Uploaded ${plural(uploaded, "file")} to Uploads.` : "Nothing was uploaded.",
      failed.length && `${plural(failed.length, "file")} failed.`,
      skipped && `${plural(skipped, "other file")} skipped.`,
    ]
      .filter(Boolean)
      .join(" ");
    // The uploads show in the gallery; only what didn't arrive needs saying, with the first reason.
    if (failed.length) failure(`${summary} ${failed[0]}`);
    else if (skipped) notifications.show({ message: summary });
    if (uploaded) onUploaded();
  }
  return { upload, uploading, link };
}

/**
 * The gallery toolbar's Import: Civitai and Reddit to browse, files and folders uploaded, a link (a Reddit post, an image or
 * video, or for administrators a Civitai or Hugging Face model) or the clipboard's images or link,
 * saved as the account's private uploads.
 */
export function GalleryImport({ upload }: { upload: ReturnType<typeof useGalleryUpload> }) {
  const phone = usePhone();
  const [importing, setImporting] = useState(false);
  const civitai = useCivitaiLink();
  const reddit = useRedditLink();
  const [url, setUrl] = useState("");
  const closeImport = () => {
    if (!upload.link.isPending) setImporting(false);
  };
  const take = (list: FileList | null) => {
    const files = [...(list || [])];
    if (files.length) void upload.upload(files);
  };
  const filesDialog = useFileDialog({ accept: mediaMimes.join(","), onChange: take });
  const folderDialog = useFileDialog({ directory: true, onChange: take });
  const paste = () =>
    void readClipboard().then(({ files, text }) => {
      if (files.length) void upload.upload(files);
      else if (/^https?:\/\/\S+$/i.test(text)) upload.link.mutate(text, { onError: failure });
      else failure("The clipboard has no image or link.");
    }, failure);
  return (
    <>
      <Menu position="bottom-end" width={menuWidth}>
        <PopupTooltip label="Import" disabled={!phone}>
          <Menu.Target>
            <Button
              {...chipProps}
              px={phone ? 4 : undefined}
              aria-label="Import"
              disabled={upload.uploading || (upload.link.isPending && !importing)}
              leftSection={phone ? undefined : <icons.import size={15} />}
            >
              {phone ? <icons.import size={16} /> : "Import"}
            </Button>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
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
                        onClick: reddit.open,
                      },
                    ]
                  : []),
              ],
              [
                ...(canReadClipboard()
                  ? [
                      {
                        id: "from-clipboard",
                        label: "From Clipboard",
                        icon: icons.paste,
                        onClick: paste,
                      },
                    ]
                  : []),
                {
                  id: "from-url",
                  label: "From URL…",
                  icon: icons.link,
                  onClick: () => {
                    upload.link.reset();
                    setImporting(true);
                  },
                },
              ],
              [
                {
                  id: "upload-files",
                  label: "Upload Files…",
                  icon: icons.upload,
                  onClick: filesDialog.open,
                },
                {
                  id: "upload-folder",
                  label: "Upload Folder…",
                  icon: icons.uploadFolder,
                  onClick: folderDialog.open,
                },
              ],
            ]}
          />
        </Menu.Dropdown>
      </Menu>
      <PhoneModal
        opened={importing}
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
            upload.link.mutate(url, {
              onSuccess: () => {
                setImporting(false);
                setUrl("");
              },
            });
          }}
        >
          <Stack>
            <Text size="sm" c="dimmed">
              {reddit.available
                ? "Save an image, a video or a Reddit post to your private Uploads."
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
    </>
  );
}
