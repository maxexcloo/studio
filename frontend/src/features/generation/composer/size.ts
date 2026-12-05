// One size vocabulary: an aspect at a resolution ("3:4 · 1K", "16:9 · 720P") or a custom
// "W × H". Radiance takes `size` as "WIDTHxHEIGHT"; sizes round to multiples of 16, as Studio's
// generate tool does (internal/plugin/generation_tools.go sizeFor).
import type { Kind } from "./models";

/** Aspects in the picker's order: square, then landscape before portrait, widening. */
export const aspects = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"] as const;

/** Image tiers scale the area; video resolutions name the short edge. */
export const resolutions: Record<Kind, string[]> = {
  image: ["1K", "2K", "4K"],
  video: ["480P", "720P", "1080P"],
};

const ratio = (aspect: string) => {
  const [w = 1, h = 1] = aspect.split(":").map(Number);
  return w / h;
};
const round = (value: number) => Math.max(16, Math.round(value / 16) * 16);

/** "1024x1536" for 2:3 at 1K. */
export function sizeOf(aspect: string, resolution: string) {
  const r = ratio(aspect);
  const value = Number.parseInt(resolution, 10);
  if (resolution.endsWith("P")) {
    const area = value * value * Math.max(r, 1 / r);
    return `${round(Math.sqrt(area * r))}x${round(Math.sqrt(area / r))}`;
  }
  const area = (value * 1024) ** 2;
  return `${round(Math.sqrt(area * r))}x${round(Math.sqrt(area / r))}`;
}

export function parseSize(size: string | undefined) {
  const [width, height] = (size ?? "").split("x").map(Number);
  return width && height ? { height, width } : undefined;
}

/** The named aspect and resolution a size is, if it is one of them. */
export function namedSize(size: string | undefined, kind: Kind) {
  for (const resolution of resolutions[kind])
    for (const aspect of aspects)
      if (sizeOf(aspect, resolution) === size) return { aspect, resolution };
  return undefined;
}

/** "3:4 · 1K", "1000 × 1200", or "Auto" when the model picks. */
export function sizeLabel(size: string | undefined, kind: Kind) {
  const named = namedSize(size, kind);
  if (named) return `${named.aspect} · ${named.resolution}`;
  const parsed = parseSize(size);
  return parsed ? `${parsed.width} × ${parsed.height}` : "Auto";
}
