// Reference uploads: a photo from the library, or images pasted into or dropped on the web dock,
// become Studio reference images. The picker loads when first used.
import { api } from "studio-web";

import { filePart } from "@/data/upload";
import { addReference } from "@/state/compose";

/** Uploads one image; the new reference joins the request when a slot is free. */
async function upload(part: Blob, name: string, slots: number) {
  const form = new FormData();
  form.append("file", part, name);
  const [saved] = (await api.request("POST /api/reference-assets/upload", { body: form })) ?? [];
  if (saved) addReference(saved.id, slots);
}

export async function uploadReference(slots: number) {
  const picked = await (
    await import("expo-image-picker")
  ).launchImageLibraryAsync({
    mediaTypes: ["images"],
    quality: 0.9,
  });
  const asset = picked.assets?.[0];
  if (asset) await upload(filePart(asset), asset.fileName ?? "reference.jpg", slots);
}

/** Pasted or dropped images, in order, while the model has free reference slots. */
export async function uploadFiles(files: File[], slots: number) {
  for (const file of files.slice(0, slots)) await upload(file, file.name || "reference.png", slots);
}
