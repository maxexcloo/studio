// Images attached to the next message: uploaded as reference pictures, sent by ID as vision input.
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ClipboardEvent, type DragEvent, useState } from "react";
import { api } from "studio-web";
import { chatQueries } from "studio-web/chat";

import { object } from "../generation/composer/models";

/** At most this many images go with one message. */
export const maxImages = 8;

const pictures = (files: Iterable<File>) =>
  [...files].filter((file) => file.type.startsWith("image/"));

/** The message's attached image IDs, their upload, and paste and drop onto the composer. */
export function useAttachments() {
  const [ids, setIds] = useState<number[]>([]);
  const upload = useMutation({
    // Files go one at a time, each attached as it lands; a failure stops the rest.
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        const form = new FormData();
        form.append("file", file, file.name || "image.png");
        const [saved] =
          (await api.request("POST /api/reference-assets/upload", { body: form })) ?? [];
        if (saved) setIds((all) => (all.length < maxImages ? [...all, saved.id] : all));
      }
    },
  });
  const add = (files: Iterable<File>) => {
    const chosen = pictures(files).slice(0, maxImages - ids.length);
    if (chosen.length) upload.mutate(chosen);
  };
  return {
    ids,
    uploading: upload.isPending,
    add,
    remove: (id: number) => setIds((all) => all.filter((each) => each !== id)),
    set: setIds,
    handlers: {
      onPaste: (event: ClipboardEvent) => {
        const files = pictures(event.clipboardData.files);
        if (!files.length) return;
        event.preventDefault();
        add(files);
      },
      onDragOver: (event: DragEvent) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      },
      onDrop: (event: DragEvent) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        add(event.dataTransfer.files);
      },
    },
  };
}

export type Attachments = ReturnType<typeof useAttachments>;

/** Whether the chat model's card says it reads images. */
export const useReadsImages = (model: string | undefined) =>
  useQuery({
    ...chatQueries.models(),
    select: (models) =>
      (models.data ?? []).some(
        (card) => object(card).id === model && object(object(card).capabilities).image === true,
      ),
  }).data ?? false;
