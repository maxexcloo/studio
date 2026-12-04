import { galleryItems, putGalleryItems } from "../gallery/store.ts";
import { dataDir } from "../persistence/data-dir.ts";
import { runtimeDatabase } from "../persistence/runtime.ts";

/** Replaces the whole test gallery with `items`. */
type FixtureItem = Parameters<typeof putGalleryItems>[0][number] & Record<string, unknown>;

export function setGallery(items: readonly FixtureItem[]) {
  runtimeDatabase(dataDir).exec("DELETE FROM studio_gallery");
  putGalleryItems(items);
}

/** Every saved item, in gallery order. */
export const gallery = () => galleryItems();
