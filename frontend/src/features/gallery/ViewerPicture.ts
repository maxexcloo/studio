// What a viewer shows of an item: its files, size and name. Gallery media maps onto it; previews
// of reference pictures and other surfaces' items already have its shape.
import type { StoreMedia } from "studio-web/types";

import { mediaFile, mediaThumb } from "../generation/composer/referenceMedia";
import { shownId } from "./mediaSource";

export type Picture = {
  id: string;
  type: "image" | "video";
  /** The full file; work still running has none. */
  url?: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  prompt?: string;
  /** A video's length, such as "0:05". */
  duration?: string;
};

/** A gallery item as the viewer shows it, keeping the record its actions and Details read. */
export type MediaPicture = Picture & { media: StoreMedia };

/** "0:05" */
export function durationLabel(seconds: number) {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export const mediaKind = (item: Pick<StoreMedia, "kind">) =>
  item.kind === "video" ? "video" : "image";

/** `upscaleShown` shows an upscaled image's upscale in its place. */
export const mediaPicture = (media: StoreMedia, upscaleShown: boolean): MediaPicture => ({
  id: String(media.id),
  type: mediaKind(media),
  url: mediaFile(shownId(media, upscaleShown)),
  thumbnailUrl: mediaThumb(shownId(media, upscaleShown)),
  width: media.width || undefined,
  height: media.height || undefined,
  prompt: media.prompt,
  duration: media.kind === "video" && media.duration ? durationLabel(media.duration) : undefined,
  media,
});

/** A title for media Studio has not named yet: its prompt's first phrase. */
export const mediaTitle = (item: Pick<StoreMedia, "kind" | "prompt" | "title">) =>
  item.title ||
  item.prompt.split(/[.,\n]/, 1)[0]?.trim() ||
  (item.kind === "video" ? "Video" : "Image");
