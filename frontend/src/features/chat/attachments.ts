// Files attached to the next message: images uploaded as reference pictures and sent by ID as
// vision input, text files written into the message.
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ClipboardEvent, type DragEvent, useState } from "react";
import { api } from "studio-web";
import { chatQueries } from "studio-web/chat";

import { object } from "../generation/composer/models";
import { fenced, isText } from "./textFiles";

/** At most this many images go with one message. */
export const maxImages = 8;

const pictures = (files: Iterable<File>) =>
  [...files].filter((file) => file.type.startsWith("image/"));

/**
 * The message's attached image IDs and their upload, and attaching by picker, paste or drop: images
 * for a model that reads them, text files into the message through `onText` as fenced blocks.
 */
export function useAttachments(onText: (text: string) => void) {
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
  const read = useMutation({
    mutationFn: async (files: File[]) => {
      const blocks = [];
      for (const file of files) {
        const text = await file.text();
        if (!isText(text)) throw new Error(`${file.name} isn't a text file or an image.`);
        blocks.push(fenced(file.name, text));
      }
      return blocks.join("\n\n");
    },
    onSuccess: onText,
  });
  const add = (files: Iterable<File>, readsImages: boolean) => {
    const all = [...files];
    const chosen = readsImages ? pictures(all).slice(0, maxImages - ids.length) : [];
    if (chosen.length) upload.mutate(chosen);
    const texts = all.filter((file) => !file.type.startsWith("image/"));
    if (texts.length) read.mutate(texts);
  };
  return {
    ids,
    uploading: upload.isPending || read.isPending,
    add,
    remove: (id: number) => setIds((all) => all.filter((each) => each !== id)),
    set: setIds,
    handlers: (readsImages: boolean) => ({
      onPaste: (event: ClipboardEvent) => {
        if (!event.clipboardData.files.length) return;
        event.preventDefault();
        add(event.clipboardData.files, readsImages);
      },
      onDragOver: (event: DragEvent) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      },
      onDrop: (event: DragEvent) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        add(event.dataTransfer.files, readsImages);
      },
    }),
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
