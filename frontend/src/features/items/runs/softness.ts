import type { StoreMedia } from "../../../api/types.gen";

/**
 * How far a repair blends either side of its place's edge, in pixels of the picture it reads (its
 * upscale's where it shows one): a share of the shorter side, within half the least margin a found
 * place has, up to the composer's most. locate.go's softness is the same.
 */
export const softness = (m: Pick<StoreMedia, "height" | "upscaleWidth" | "width">) => {
  const side = (Math.min(m.width, m.height) * (m.upscaleWidth || m.width)) / m.width;
  return Math.min(Math.max(Math.round(side * 0.015), 1), 64);
};
