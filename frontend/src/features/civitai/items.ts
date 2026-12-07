// Civitai's answers as the browser shows them. Studio passes Civitai's own records through
// (internal/plugins/civitai), so tiles, details and Recreate read them here once.
import type { CivitaiItem, CivitaiModel } from "studio-web/civitai";
import type { JSONValue } from "studio-web/types";

import type { BrowserPicture } from "../gallery/BrowserGrid";
import type { CivitaiSearch } from "./civitai";
import { civitaiRatings } from "./civitai";

type Meta = Record<string, JSONValue>;

const object = (value: JSONValue | undefined): Meta =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** Text or a number as text; anything else is empty. */
export const text = (value: JSONValue | undefined) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

/** A Civitai media URL with its image host's options (`width=450`) in place of any it had. */
function civitaiSized(url: string, options: string) {
  if (!url.startsWith("https://image.civitai.com/")) return url;
  const parts = url.split("/");
  const at = parts.findIndex((part) => /^(width|original|anim|transcode)=/.test(part));
  if (at >= 0) parts[at] = options;
  else parts.splice(parts.length - 1, 0, options);
  return parts.join("/");
}

/**
 * A smaller rendition for tiles: Civitai's image host takes its size in the path, sends images
 * as WebP when optimised, and still frames for videos.
 */
export const civitaiThumb = (url: string, width = 450) =>
  civitaiSized(url, `anim=false,width=${width},optimized=true`);

/** A video transcoded to a width, a fraction of the original's size; Import keeps the original. */
export const civitaiVideo = (url: string, width: number) =>
  civitaiSized(url, `transcode=true,width=${width}`);

export const picture = (item: {
  url: string;
  type?: string;
  kind?: string;
  width: number;
  height: number;
}): BrowserPicture => ({
  url: item.url,
  thumbnailUrl: civitaiThumb(item.url),
  type: (item.kind ?? item.type) === "video" ? "video" : "image",
  width: item.width,
  height: item.height,
});

/** Civitai's rating level, a bit or an older name, as its bits. */
export function ratingBits(level: JSONValue | undefined) {
  const names: Record<string, number> = { Mature: 4, None: 1, Soft: 2, X: 8 };
  const value = text(level);
  return names[value] ?? (Number(value) || 0);
}

/** Shown on civitai.red rather than civitai.com: rated R or above. */
export const mature = (level: JSONValue | undefined) => ratingBits(level) >= 4;

/** The settings Civitai lists for an item, which it nests one level deeper for a single item. */
export function metaOf(item: CivitaiItem): Meta {
  const meta = object(item.meta);
  return typeof meta.meta === "object" ? object(meta.meta) : meta;
}

/** What made an item, where Civitai has it. */
export function recipeOf(item: CivitaiItem) {
  const meta = metaOf(item);
  const prompt = text(meta.prompt).trim();
  return prompt ? { prompt, negative: text(meta.negativePrompt).trim() } : null;
}

export interface CivitaiResource {
  name?: string;
  type?: string;
  versionId?: number;
  hash?: string;
  weight?: number;
}

/** The models and LoRAs an item names: Civitai's resources, with version IDs where it has them. */
export function resourcesOf(item: CivitaiItem): CivitaiResource[] {
  const meta = metaOf(item);
  const list = (value: JSONValue | undefined) => (Array.isArray(value) ? value.map(object) : []);
  const weight = (value: JSONValue | undefined) => (typeof value === "number" ? value : undefined);
  return [
    ...list(meta.civitaiResources).map((resource) => ({
      type: text(resource.type) || undefined,
      versionId: Number(resource.modelVersionId) || undefined,
      weight: weight(resource.weight),
    })),
    ...list(meta.resources).map((resource) => ({
      name: text(resource.name) || undefined,
      type: text(resource.type) || undefined,
      hash: text(resource.hash) || undefined,
      weight: weight(resource.weight),
    })),
  ];
}

/** A model's cover: its newest version's first image. */
export const coverOf = (model: CivitaiModel) => {
  const image = model.modelVersions?.[0]?.images?.[0];
  return image && picture(image);
};

/** The rating levels a search asks for as Civitai's bits, or the account's own levels. */
export const ratingMask = (ratings: string[]) =>
  civitaiRatings
    .filter(({ value }) => ratings.includes(value))
    .reduce((mask, { value }) => mask | Number(value), 0);

/** A model listing's query for Studio's Civitai plugin. */
export function modelsQuery(page: CivitaiSearch) {
  const rating = ratingMask(page.ratings);
  return {
    baseModel: page.baseModels,
    kind: page.types,
    period: page.period,
    q: page.query || undefined,
    rating: rating ? String(rating) : undefined,
    sort: page.sort,
    tag: page.tag || undefined,
    username: page.username || undefined,
  };
}

/** An image or video listing's query for Studio's Civitai plugin. */
export function mediaQuery(page: CivitaiSearch) {
  const rating = ratingMask(page.ratings);
  return {
    baseModel: page.baseModels,
    kind: page.view === "videos" ? "video" : "image",
    period: page.period,
    rating: rating ? String(rating) : undefined,
    sort: page.sort,
    tagId: page.tagId ? String(page.tagId) : undefined,
    username: page.username || undefined,
    versionId: page.modelVersionId ? String(page.modelVersionId) : undefined,
  };
}

/** A model's description as plain text: Civitai writes it as HTML. */
export const plainText = (html = "") =>
  new DOMParser()
    .parseFromString(html.replace(/<(?:br|\/p|\/li|\/h\d)[^>]*>/gi, "$&\n"), "text/html")
    .body.textContent?.trim() ?? "";
