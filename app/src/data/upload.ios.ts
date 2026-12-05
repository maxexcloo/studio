import { File } from "expo-file-system";
import type { ImagePickerAsset } from "expo-image-picker";

/** A picked file as a form part. expo/fetch reads it through File.bytes(). */
export const filePart = (asset: ImagePickerAsset): Blob => new File(asset.uri);
