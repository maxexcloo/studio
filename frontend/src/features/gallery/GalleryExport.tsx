import { Button, Modal, Stack, Text } from "@mantine/core";
import { useId, useState } from "react";
import { type MediaFilter, api } from "studio-web";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { plural } from "../../ui/plural";
import { closeWhenTop } from "../../ui/popupClicks";
import { summaryFilter } from "./galleryState";
import { useUpscaleShown } from "./upscale";

/** The address of a ZIP of every item the filter matches, upscaled copies in place while shown. */
export function exportHref(filter: MediaFilter, upscaled: boolean) {
  return api.url("GET /api/gallery/export", {
    query: { ...summaryFilter(filter), ...(upscaled && { upscaled: "true" }) },
  });
}

/**
 * Export Gallery…: every item the view matches as one ZIP, which Studio streams straight to the
 * browser's downloads. `total` is absent while the view can't count them, as under Similar.
 */
export function useGalleryExport(
  filter: MediaFilter,
  total: number | null | undefined,
  noun: string,
) {
  const id = useId();
  const [opened, setOpened] = useState(false);
  const [upscaleShown] = useUpscaleShown();
  const close = () => setOpened(false);
  const action = { label: "Export Gallery…", disabled: !total, onClick: () => setOpened(true) };
  const dialog = (
    <Modal
      id={id}
      opened={opened && Boolean(total)}
      onClose={closeWhenTop(id, close)}
      title="Export Gallery"
      size="md"
      variant="compact"
    >
      <Stack>
        <Text size="sm">
          Download {plural(total ?? 0, noun)} matching this view as one ZIP
          {upscaleShown && ", with upscaled copies in place of their originals"}.
        </Text>
        <DialogFooter onCancel={close}>
          <Button component="a" href={exportHref(filter, upscaleShown)} download onClick={close}>
            Export
          </Button>
        </DialogFooter>
      </Stack>
    </Modal>
  );
  return { action, dialog };
}
