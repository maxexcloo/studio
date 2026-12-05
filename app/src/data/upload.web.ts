import type { ImagePickerAsset } from "expo-image-picker";

/** A picked file as a form part: the browser picker hands over the File itself. */
export const filePart = (asset: ImagePickerAsset): Blob => {
  if (!asset.file) throw new Error("The browser did not provide the picked file");
  return asset.file;
};
