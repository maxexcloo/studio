// One size vocabulary: an aspect at a resolution ("3:4 · 1K", "16:9 · 720p") or a custom
// "W × H". Radiance takes `size` as "WIDTHxHEIGHT"; sides round to the model's size multiple, else
// 16, as Studio's generate tool does (internal/plugin/generation_tools.go sizeFor).
import type { Kind } from "./models";

/** Each output's aspects in the picker's order: video's widest first, images' square first. */
export const aspects: Record<Kind, string[]> = {
  image: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"],
  video: ["16:9", "9:16", "1:1", "4:3", "3:4"],
};

/** Image tiers scale the area; video resolutions name the short edge. */
export const resolutions: Record<Kind, string[]> = {
  image: ["1K", "2K", "4K"],
  video: ["480p", "720p", "1080p"],
};

/** The tier Size & Aspect opens on when the size is the model's own. */
export const firstTier: Record<Kind, string> = { image: "1K", video: "720p" };

const ratio = (aspect: string) => {
  const [w = 1, h = 1] = aspect.split(":").map(Number);
  return w / h;
};
/** "1024x1536" for 2:3 at 1K. */
export function sizeOf(aspect: string, resolution: string, multiple = 16) {
  const round = (value: number) => Math.max(multiple, Math.round(value / multiple) * multiple);
  const r = ratio(aspect);
  const value = Number.parseInt(resolution, 10);
  const area = resolution.endsWith("p") ? value * value * Math.max(r, 1 / r) : (value * 1024) ** 2;
  return `${round(Math.sqrt(area * r))}x${round(Math.sqrt(area / r))}`;
}

/** A size of about one megapixel in `size`'s shape (square without one), within the model's limits. */
export function draftSize(size: string | undefined, multiple = 16, maxPixels = Infinity) {
  const shape = parseSize(size) ?? { height: 1, width: 1 };
  const [width = 0, height = 0] = sizeOf(`${shape.width}:${shape.height}`, "1K", multiple)
    .split("x")
    .map(Number);
  return limitSize(width, height, multiple, maxPixels);
}

/** The largest image a model makes: 2K where a 2048 px square fits, else its square's side. */
export function maxSize(pixels: number) {
  const tier = [4, 2, 1].find((k) => (k * 1024) ** 2 <= pixels);
  return tier ? `${tier}K` : `${Math.floor(Math.sqrt(pixels))} px`;
}

/** Whether a model makes `size`: at most `maxPixels`, where its card states a limit. */
export function fits(size: string | undefined, maxPixels: number | undefined) {
  const parsed = parseSize(size);
  return !parsed || !maxPixels || parsed.width * parsed.height <= maxPixels;
}

/**
 * A custom size the model makes: each side snapped down to its multiple, then scaled down, keeping
 * the shape, to fit `maxPixels`.
 */
export function limitSize(width: number, height: number, multiple = 16, maxPixels = Infinity) {
  const scale = Math.min(1, Math.sqrt(maxPixels / (width * height)));
  const side = (value: number) =>
    Math.max(multiple, Math.floor((value * scale) / multiple) * multiple);
  return `${side(width)}x${side(height)}`;
}

export function parseSize(size: string | undefined) {
  const [width, height] = (size ?? "").split("x").map(Number);
  return width && height ? { height, width } : undefined;
}

/** The named aspect and resolution a size is, if it is one of them. */
export function namedSize(size: string | undefined, kind: Kind, multiple?: number) {
  for (const resolution of resolutions[kind])
    for (const aspect of aspects[kind])
      if (sizeOf(aspect, resolution, multiple) === size) return { aspect, resolution };
  return undefined;
}

/** "3:4 · 1K", "1000 × 1200", or "Auto" when the model picks. */
export function sizeLabel(size: string | undefined, kind: Kind, multiple?: number) {
  const named = namedSize(size, kind, multiple);
  if (named) return `${named.aspect} · ${named.resolution}`;
  const parsed = parseSize(size);
  return parsed ? `${parsed.width} × ${parsed.height}` : "Auto";
}
