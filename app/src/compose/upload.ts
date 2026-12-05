// Reference uploads: a photo from the library becomes a Studio reference image. The picker loads
// when first used.
import { api } from "studio-web";

import { filePart } from "@/data/upload";
import { addReference } from "@/state/compose";
import { notify } from "@/ui/feedback";

/** Picks one image and uploads it; the new reference joins the request when a slot is free. */
export async function uploadReference(slots: number) {
  const picked = await (
    await import("expo-image-picker")
  ).launchImageLibraryAsync({
    mediaTypes: ["images"],
    quality: 0.9,
  });
  const asset = picked.assets?.[0];
  if (!asset) return;
  const form = new FormData();
  form.append("file", filePart(asset), asset.fileName ?? "reference.jpg");
  try {
    const [saved] = (await api.request("POST /api/reference-assets/upload", { body: form })) ?? [];
    if (saved) addReference(saved.id, slots);
  } catch (error) {
    notify(error instanceof Error ? error.message : "Could not upload the image", "warning");
  }
}
