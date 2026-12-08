import type { QueueVideoLength } from "studio-web/types";

const common = [2, 3, 5, 8, 10, 15];

/**
 * The Length chip's choices in seconds: the common lengths as the clips the model makes for them,
 * rounding up a frame step as Radiance does, with its shortest and longest; the common lengths
 * when its card doesn't say.
 */
export function videoLengths(length?: QueueVideoLength) {
  if (!length) return common;
  const { fps, frameStep, maxFrames, minFrames } = length;
  const frames = (seconds: number) =>
    minFrames +
    Math.max(0, Math.ceil((Math.ceil(seconds * fps - 1e-9) - minFrames) / frameStep)) * frameStep;
  return [
    ...new Set([minFrames, ...common.map(frames).filter((each) => each < maxFrames), maxFrames]),
  ].map((each) => each / fps);
}

/** A length as Studio writes it everywhere: "5 s", "2.5 s". */
export const secondsLabel = (seconds: number) => `${Number(seconds.toFixed(1))} s`;
