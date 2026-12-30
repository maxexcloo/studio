import type { JobrequestUpscaleEngine } from "../../api/types.gen";

/** An upscale's size: a scale, a long side to reach, or a clip's largest that its upscaler makes. */
export type Size = { scale: number } | { target: number } | { largest: true };
export type Fit = { scale: number; width: number; height: number };

type Dimensions = { width: number; height: number };

/** A long side named as the composer names sizes: 2048 px reads 2K. */
export const edgeLabel = (edge: number) => (edge % 1024 ? `${edge} px` : `${edge / 1024}K`);

export const sizeKey = (s: Size) =>
  "largest" in s ? "largest" : "scale" in s ? `${s.scale}x` : String(s.target);
export const sizeOf = (key: string | undefined): Size =>
  key === "largest"
    ? { largest: true }
    : key?.endsWith("x")
      ? { scale: Number.parseInt(key) }
      : key
        ? { target: Number(key) }
        : { scale: 4 };

/** An upscale's strengths the menu offers, a remembered one of another value included, highest first. */
export const strengths = (own: number) =>
  [...new Set([1, 0.9, 0.8, 0.7, 0.6, 0.5, own])].sort((a, b) => b - a);

/** What an image's upscale makes, as Studio works it out: the target long side at the image's aspect, else the image times its scale. */
export function resultSize(m: Dimensions, s: { scale: number } | { target: number }): Dimensions {
  const w = Math.max(1, m.width),
    h = Math.max(1, m.height);
  if ("scale" in s) return { width: s.scale * w, height: s.scale * h };
  return w >= h
    ? { width: s.target, height: Math.max(1, Math.round((s.target * h) / w)) }
    : { width: Math.max(1, Math.round((s.target * w) / h)), height: s.target };
}

/**
 * The sizes an upscaler makes of an image, smallest first: 2× and 4×, then the long sides it
 * reaches above the image's own. Radiance restores at the smallest of 1×, 2× and 4× that covers the
 * result, so the upscaler must offer that scale.
 */
export const imageSizes = (m: Dimensions, e: JobrequestUpscaleEngine) =>
  [
    ...[2, 4].map((scale) => ({ scale })),
    ...(e.targets ?? [])
      .filter((target) => target > Math.max(m.width, m.height))
      .map((target) => ({ target })),
  ].filter((s) => {
    const made = resultSize(m, s);
    const restored = [1, 2, 4].find(
      (k) => k * m.width >= made.width && k * m.height >= made.height,
    );
    return !!restored && !!e.scales?.includes(restored);
  });

/**
 * The scales an upscaler makes of a clip, smallest first: Radiance upscales clips by a whole scale
 * only, to at most its longest side and to sides that are a multiple of its own.
 */
export const videoFits = (m: Dimensions, e: JobrequestUpscaleEngine): Fit[] =>
  [2, 4]
    .filter((scale) => e.scales?.includes(scale))
    .map((scale) => ({ scale, width: scale * m.width, height: scale * m.height }))
    .filter(
      (f) =>
        (!e.maxVideoSide || Math.max(f.width, f.height) <= e.maxVideoSide) &&
        (!e.videoMultiple || (f.width % e.videoMultiple === 0 && f.height % e.videoMultiple === 0)),
    );

/** The fit an upscaler makes of a clip for a size: that scale when it fits, else the largest that does. */
export function videoFit(m: Dimensions, e: JobrequestUpscaleEngine, s: Size): Fit | undefined {
  const fits = videoFits(m, e);
  return ("scale" in s && fits.find((f) => f.scale === s.scale)) || fits.at(-1);
}
