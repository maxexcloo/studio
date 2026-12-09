import type { StoreMedia } from "studio-web/types";
import { thumbHashToDataURL } from "thumbhash";

import { api } from "./client";

/** A gallery item; `thumbhash` is a placeholder Studio's API would need to add. */
export type Media = StoreMedia & { thumbhash?: string };
export type MediaParams = {
  steps?: number;
  guidance?: number;
  seed?: number;
  size?: string;
  aspectRatio?: string;
  sampler?: string;
  scheduler?: string;
  negativePrompt?: string;
  loras?: { name: string; strength: number }[];
};

const params = (m: Pick<StoreMedia, "id">) => ({ params: { id: String(m.id) } });
export const thumbUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/thumb", params(m));
export const fileUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/file", params(m));
export const posterUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/frame", params(m));
export const paramsOf = (m: StoreMedia) => (m.params ?? {}) as MediaParams;

const placeholders = new Map<string, string>();
/** The ThumbHash placeholder shown while a thumbnail loads. */
export function placeholder(m: Media) {
  if (!m.thumbhash) return "";
  let url = placeholders.get(m.thumbhash);
  if (!url)
    placeholders.set(
      m.thumbhash,
      (url = thumbHashToDataURL(Uint8Array.from(atob(m.thumbhash), (c) => c.charCodeAt(0)))),
    );
  return url;
}
