import { expect, test } from "vitest";

import type { JobrequestUpscaleEngine } from "../../api/types.gen";
import {
  imageSizes,
  matchedImageSize,
  namedEngines,
  resultSize,
  sizeKey,
  sizeOf,
  strengths,
  videoFit,
  videoFits,
} from "./upscale-sizes";

const engine = (maxVideoSide: number, videoMultiple: number): JobrequestUpscaleEngine => ({
  id: "seedvr2",
  name: "SeedVR2",
  scales: [1, 2, 4],
  targets: [2048, 4096],
  videos: true,
  maxVideoSide,
  videoMultiple,
  strength: true,
});

test("upscalers list A–Z, and only those sharing a name add their ID", () => {
  const engine = (id: string, name: string) => ({ id, name }) as JobrequestUpscaleEngine;
  const named = namedEngines([engine("b2", "Sharp"), engine("c", "Clear"), engine("a1", "Sharp")]);
  expect(named.map((e) => [e.id, e.name])).toEqual([
    ["c", "Clear"],
    ["a1", "Sharp · a1"],
    ["b2", "Sharp · b2"],
  ]);
});

test("the strengths offered hold a remembered one between them", () => {
  expect(strengths(1)).toEqual([1, 0.9, 0.8, 0.7, 0.6, 0.5]);
  expect(strengths(0.65)).toEqual([1, 0.9, 0.8, 0.7, 0.65, 0.6, 0.5]);
});

test("a clip is offered only the whole scales whose result fits its upscaler", () => {
  const clip = { width: 768, height: 432 };
  // 4× would be 3072×1728, over a 1024 px side; 2× is 1536×864, over it too.
  expect(videoFits(clip, engine(1024, 8))).toEqual([]);
  expect(videoFits({ width: 512, height: 288 }, engine(1024, 8))).toEqual([
    { scale: 2, width: 1024, height: 576 },
  ]);
  // A side that isn't a multiple of the upscaler's is skipped.
  expect(videoFits({ width: 510, height: 286 }, engine(1024, 8))).toEqual([]);
  expect(videoFits(clip, engine(0, 0)).map((f) => f.scale)).toEqual([2, 4]);
});

test("a clip falls back to the largest scale that fits", () => {
  const clip = { width: 512, height: 288 };
  expect(videoFit(clip, engine(1024, 8), { scale: 4 })).toEqual({
    scale: 2,
    width: 1024,
    height: 576,
  });
  expect(videoFit(clip, engine(1024, 8), { largest: true })?.scale).toBe(2);
  expect(videoFit(clip, engine(4096, 8), { scale: 2 })?.scale).toBe(2);
  expect(videoFit(clip, engine(4096, 8), { target: 2048 })?.scale).toBe(4);
  expect(videoFit({ width: 768, height: 432 }, engine(1024, 8), { largest: true })).toBe(undefined);
});

test("an image's upscale size keeps its aspect ratio, and sizes read back from their keys", () => {
  expect(resultSize({ width: 1024, height: 768 }, { scale: 2 })).toEqual({
    width: 2048,
    height: 1536,
  });
  expect(resultSize({ width: 768, height: 1024 }, { target: 4096 })).toEqual({
    width: 3072,
    height: 4096,
  });
  for (const key of ["2x", "4x", "2048", "largest"]) expect(sizeKey(sizeOf(key))).toBe(key);
  expect(sizeOf(undefined)).toEqual({ scale: 4 });
});

test("an image is offered only the sizes its upscaler's scales reach, with duplicate dimensions combined", () => {
  const square = { width: 1024, height: 1024 };
  // 2× restores at 2×, which a 4×-only upscaler doesn't run; 4K makes the same 4096×4096 as 4×.
  expect(imageSizes(square, { ...engine(0, 0), scales: [4] })).toEqual([{ scale: 4 }]);
  // On 1024×1024, 2K equals 2× (2048×2048) and 4K equals 4× (4096×4096), so only one of each lists.
  expect(imageSizes(square, engine(0, 0))).toEqual([{ scale: 2 }, { scale: 4 }]);
  // On 1280×1280, 2× (2560), 4× (5120), 2K (2048) and 4K (4096) are all distinct, so all four list.
  expect(imageSizes({ width: 1280, height: 1280 }, engine(0, 0))).toEqual([
    { scale: 2 },
    { scale: 4 },
    { target: 2048 },
    { target: 4096 },
  ]);
  // A remembered target matches the scale row that produces identical dimensions.
  expect(matchedImageSize([square], imageSizes(square, engine(0, 0)), { target: 4096 })).toEqual({
    scale: 4,
  });
  expect(matchedImageSize([square], imageSizes(square, engine(0, 0)), { target: 2048 })).toEqual({
    scale: 2,
  });
  // A long side the image already reaches isn't offered.
  expect(imageSizes({ width: 2048, height: 1024 }, engine(0, 0))).not.toContainEqual({
    target: 2048,
  });
});

test("sizes of several images are one only where every image comes out the same", () => {
  const small = { width: 1024, height: 1024 },
    large = { width: 1280, height: 1280 };
  const mixed = imageSizes(small, engine(0, 0), [small, large]);
  // 2K is 2× on the smaller alone, and 4K is 4×.
  expect(mixed).toEqual([{ scale: 2 }, { scale: 4 }, { target: 2048 }, { target: 4096 }]);
  expect(matchedImageSize([small, large], mixed, { target: 2048 })).toEqual({ target: 2048 });
  const alike = [small, { ...small }];
  const same = imageSizes(small, engine(0, 0), alike);
  expect(same).toEqual([{ scale: 2 }, { scale: 4 }]);
  expect(matchedImageSize(alike, same, { target: 2048 })).toEqual({ scale: 2 });
});
