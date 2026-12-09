import type { StoreMedia } from "studio-web/types";
import { thumbHashToDataURL } from "thumbhash";

import { api } from "./client";

/** A gallery item; `thumbhash` is a placeholder Studio's API would need to add. */
export type Media = StoreMedia & { thumbhash?: string };
export type MediaParams = {
  /** Radiance's settings by their friendly names, read from its own keys. */
  steps?: number;
  guidance?: number;
  negativePrompt?: string;
  aspectRatio?: string;
  loras?: { name: string; strength: number }[];
  seed?: number;
  size?: string;
  sampler?: string;
  scheduler?: string;
  n?: number;
  quality?: string;
  resolution?: string;
  served?: string;
  referenceIds?: (number | { id: number; role?: string })[];
  referenceRoles?: string[];
};

const params = (m: Pick<StoreMedia, "id">) => ({ params: { id: String(m.id) } });
export const thumbUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/thumb", params(m));
export const fileUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/file", params(m));
export const posterUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/frame", params(m));
const ratio = (w: number, h: number): string => (h ? ratio(h, w % h) : `${w}`);
/** An item's settings; Radiance keeps them under its own names (`num_inference_steps`...). */
export function paramsOf(m: StoreMedia): MediaParams {
  const r = (m.params ?? {}) as Record<string, unknown>;
  const size = /^(\d+)x(\d+)$/.exec(String(r.size ?? ""));
  const loras = (Array.isArray(r.loras) ? r.loras : []).flatMap((l) => {
    if (typeof l === "string") {
      const at = l.lastIndexOf(":");
      return [
        { name: at > 0 ? l.slice(0, at) : l, strength: at > 0 ? Number(l.slice(at + 1)) : 1 },
      ];
    }
    const o = l as { name?: string; strength?: number };
    return o.name ? [{ name: o.name, strength: o.strength ?? 1 }] : [];
  });
  return {
    ...(r as MediaParams),
    steps: r.num_inference_steps as number | undefined,
    guidance: r.guidance_scale as number | undefined,
    negativePrompt: r.negative_prompt as string | undefined,
    aspectRatio: size
      ? `${+size[1] / +ratio(+size[1], +size[2])}:${+size[2] / +ratio(+size[1], +size[2])}`
      : undefined,
    loras,
  };
}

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
