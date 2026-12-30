import { expect, test } from "vitest";

import type { LibraryEntry } from "../../api/types.gen";
import { loraKind, runsLora, suits } from "./lora-base";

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

const IMAGES = [
  "MiniMax H3 Image",
  "MiniMax H3 Image Turbo",
  "MiniMax H3 Turbo Image",
  "MiniMax H3 T2I",
  "MiniMax H3 I2I",
  "H3 Image",
  "minimax_h3_turbo_image",
];
const VIDEOS = [
  "MiniMax H3",
  "FastH3",
  "H3",
  "MiniMax H3 Turbo",
  "MiniMax H3 Video",
  "MiniMax H3 FL2V",
  "MiniMax H3 REF2V",
  "MiniMax H3 I2V",
  "MiniMax H3 T2V",
  "MiniMax H3 Image to Video",
];

test("H3's image and video bases never suit each other, however they are named", () => {
  for (const image of IMAGES) {
    for (const taken of ["MiniMax H3 Image", "H3 Image"])
      expect(suits(image, taken), `${image} for ${taken}`).toBe(true);
    for (const video of VIDEOS) {
      expect(suits(image, video), `${image} for ${video}`).toBe(false);
      expect(suits(video, image), `${video} for ${image}`).toBe(false);
    }
  }
  for (const video of VIDEOS)
    for (const taken of ["MiniMax H3", "FastH3", "H3", "MiniMax H3 Video"])
      expect(suits(video, taken), `${video} for ${taken}`).toBe(true);
});

test.each([
  ["MiniMax H3 2.0 Image", "MiniMax H3", false],
  ["MiniMax H3 2.0 Image", "MiniMax H3 2.0 Image", true],
  ["Flux 3 Video", "Flux 3", false],
  ["Flux 3 Video", "Flux 3 Video", true],
  ["Flux 3 Image", "Flux 3 Video", false],
  ["Flux 3", "Flux 3 Video", false],
  ["Hunyuan Video", "Hunyuan", false],
  ["Hunyuan Video", "Hunyuan Video", true],
  ["Wan Video 2.7", "Wan Image 2.7", false],
  ["Wan Image 2.7", "Wan Video 2.7", false],
  ["Wan Video 2.7", "Wan 2.7", true],
  ["Wan 2.7 Image", "Wan 2.7", false],
  ["Wan 2.1", "Wan Video 2.1", true],
  ["LTX-2 I2V", "LTX-2", true],
])("%s for a model that takes %s: %s", (base, taken, want) => {
  expect(suits(base, taken)).toBe(want);
});

const model = (kind: string, family: string, ...loraBases: string[]) => ({
  capabilities: { kind },
  family,
  loraBases,
});
const lora = (data: { base?: string; family?: string }, baseModel?: string) =>
  ({ data, id: "style", kind: "loras", source: baseModel && { baseModel } }) as LibraryEntry;
const video = model("video", "minimax_h3", "MiniMax H3"),
  image = model("image", "minimax_h3_image", "MiniMax H3 Image");

test("A LoRA's type comes from its base model before its family", () => {
  const models = [video, image];
  expect(loraKind(models, lora({ base: "MiniMax H3 Turbo Image" }))).toBe("image");
  expect(loraKind(models, lora({}, "MiniMax H3"))).toBe("video");
  expect(loraKind(models, lora({ base: "", family: "" }, "MiniMax H3 T2I"))).toBe("image");
  // A wrong family never outweighs the base.
  expect(loraKind(models, lora({ base: "MiniMax H3 Image", family: "minimax_h3" }))).toBe("image");
  expect(loraKind([video], lora({ base: "MiniMax H3 Image", family: "minimax_h3" }))).toBe(
    undefined,
  );
  expect(loraKind(models, lora({ base: "Someone's Merge", family: "minimax_h3" }))).toBe("video");
  expect(loraKind(models, lora({ family: "minimax_h3_image" }))).toBe("image");
  expect(loraKind(models, lora({}))).toBe(undefined);
});

test("A model runs a LoRA by its base, or by its family where no base is known", () => {
  expect(runsLora(video, lora({ base: "FastH3" }))).toBe(true);
  expect(runsLora(image, lora({ base: "FastH3", family: "minimax_h3_image" }))).toBe(false);
  expect(runsLora(video, lora({ family: "minimax_h3" }))).toBe(true);
  expect(runsLora(image, lora({ family: "minimax_h3" }))).toBe(false);
  // Even a card that names the other kind's base doesn't run it.
  expect(runsLora(model("image", "h", "MiniMax H3"), lora({ base: "MiniMax H3" }))).toBe(false);
});
