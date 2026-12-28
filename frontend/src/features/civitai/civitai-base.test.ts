import { expect, test } from "vitest";

import { suits } from "./civitai-base";

test("a base model suits a model that takes its name or a variant of it", () => {
  expect(suits("Krea 2", "Krea 2")).toBe(true);
  expect(suits("Krea 2 Turbo", "Krea 2")).toBe(true);
  expect(suits("Qwen-Image 2.1", "Qwen 2.1")).toBe(true);
  expect(suits("ZImageTurbo", "Z-Image")).toBe(true);
  expect(suits("Z-Image Turbo", "ZImageTurbo")).toBe(true);
  expect(suits("SDXL 1.0", "SDXL")).toBe(true);
  expect(suits("SDXL Lightning", "SDXL 1.0")).toBe(true);
  expect(suits("Flux.1 D", "Flux 1")).toBe(true);
  expect(suits("Flux.1 D", "Flux.1 Dev")).toBe(true);
  expect(suits("Flux.1 S", "Flux.1 Schnell")).toBe(true);
  expect(suits("Flux.2 D", "Flux 2")).toBe(true);
  expect(suits("Flux.2 Klein 9B-base", "Flux 2 Klein 9B")).toBe(true);
  expect(suits("Qwen", "Qwen-Image")).toBe(true);
  expect(suits("Qwen-Image", "Qwen")).toBe(true);
  expect(suits("Wan Video 2.1 T2V", "Wan 2.1")).toBe(true);
  expect(suits("Wan Video 2.2 T2V-A14B", "Wan 2.2")).toBe(true);
  expect(suits("LTXV 2", "LTX-2")).toBe(true);
  expect(suits("LTXV2", "LTX-2")).toBe(true);
  expect(suits("LTX-Video", "LTXV")).toBe(true);
  expect(suits("MiniMax H3", "H3")).toBe(true);
  expect(suits("FastH3", "MiniMax H3")).toBe(true);
  expect(suits("MiniMax H3 Image", "MiniMax H3 Image")).toBe(true);
  expect(suits("HiDream", "HiDream-I1")).toBe(true);
  expect(suits("SD 3.5", "SD3.5")).toBe(true);
  expect(suits("SD 1.5", "SD1.5")).toBe(true);
  expect(suits("Chroma", "Chroma")).toBe(true);
  expect(suits("MOSS", "MOSS")).toBe(true);
  expect(suits("Sana", "Sana")).toBe(true);

  expect(suits("Qwen 2.1", "Qwen 2")).toBe(false);
  expect(suits("Krea 2", "Krea 2 Turbo")).toBe(false);
  expect(suits("Illustrious", "SDXL")).toBe(false);
  expect(suits("Pony", "SDXL")).toBe(false);
  expect(suits("NoobAI", "SDXL")).toBe(false);
  expect(suits("Flux.1 S", "Flux.1 D")).toBe(false);
  expect(suits("Flux.1 D", "Flux")).toBe(false);
  expect(suits("Flux.2 D", "Flux")).toBe(false);
  expect(suits("Flux.2 D", "Flux.1 D")).toBe(false);
  expect(suits("Wan Video 2.2 T2V", "Wan 2.1")).toBe(false);
  expect(suits("LTXV 2", "LTX-Video")).toBe(false);
  expect(suits("MiniMax H3 Image", "MiniMax H3")).toBe(false);
  expect(suits("", "SDXL")).toBe(false);
});
