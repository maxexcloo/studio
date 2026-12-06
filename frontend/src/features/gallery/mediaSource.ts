import type { StoreMedia } from "studio-web/types";

/**
 * The media that stands for an item wherever it shows, shares or downloads: its upscale while
 * Show Upscale (`useUpscaleShown`) is on, else the item.
 */
export const shownId = (item: Pick<StoreMedia, "id" | "upscaleId">, upscaleShown: boolean) =>
  (upscaleShown && item.upscaleId) || item.id;
