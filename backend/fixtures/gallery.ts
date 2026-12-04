import { galleryItems, putGalleryItems } from "../gallery/store.ts";
import { dataDir } from "../persistence/data-dir.ts";
import { runtimeDatabase } from "../persistence/runtime.ts";

/** Replaces the whole test gallery with `items`. */
export function setGallery(items: Parameters<typeof putGalleryItems>[0]) {
  runtimeDatabase(dataDir).exec("DELETE FROM studio_gallery");
  putGalleryItems(items);
}

/** Every saved item, in gallery order. */
export const gallery = () => galleryItems();
