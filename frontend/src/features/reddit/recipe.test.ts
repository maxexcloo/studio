import { expect, test } from "vitest";

import type { LibraryEntry, MediaAIMetadata } from "../../api/types.gen";
import { recipeFor } from "./recipe";

const lora = (id: string, data: { base?: string; family?: string }): LibraryEntry => ({
  id,
  kind: "loras",
  name: id,
  description: "",
  data,
  installed: true,
  uncensored: false,
  version: 1,
});
const model = (id: string, kind: string, family: string, loraBases: string[]) => ({
  id,
  capabilities: { kind },
  family,
  loraBases,
});
const made = (...names: string[]): MediaAIMetadata => ({
  tool: "ComfyUI",
  resources: names.map((name) => ({ name, type: "lora", weight: 0.7 })),
});
const names = (r: ReturnType<typeof recipeFor>) => r.made?.loras.map((l) => l.name);

// One family makes both, as Flux 3 does, its image model listed first.
const models = [
  model("flux-image", "image", "flux3", ["Flux 3"]),
  model("flux-video", "video", "flux3", ["Flux 3 Video"]),
  model("wan-video", "video", "wan", ["Wan Video 2.1"]),
];
const loras = [
  lora("still", { base: "Flux 3", family: "flux3" }),
  lora("moving", { base: "Flux 3 Video", family: "flux3" }),
  lora("clip", { base: "Wan Video 2.1 T2V", family: "wan" }),
  lora("family-only", { family: "flux3" }),
  lora("unknown", {}),
];

test("a video LoRA never picks an image model, nor an image item a video one", () => {
  expect(recipeFor(made("moving"), "video", loras, models)).toEqual({
    made: { model: "flux-video", loras: [{ name: "moving", strength: 0.7, enabled: true }] },
    unfit: 0,
  });
  expect(recipeFor(made("moving"), "image", loras, models)).toEqual({ unfit: 1 });
  expect(recipeFor(made("clip"), "image", loras, models)).toEqual({ unfit: 1 });
  expect(recipeFor(made("still"), "image", loras, models).made?.model).toBe("flux-image");
});

test("a base's variant matches its model", () => {
  expect(recipeFor(made("clip"), "video", loras, models).made?.model).toBe("wan-video");
});

test("a LoRA known by family alone takes that family's model of the item's kind", () => {
  expect(recipeFor(made("family-only"), "image", loras, models).made?.model).toBe("flux-image");
  expect(recipeFor(made("family-only"), "video", loras, models).made?.model).toBe("flux-video");
});

test("LoRAs the chosen model doesn't run are left out and counted", () => {
  const mixed = recipeFor(made("moving", "still", "unknown"), "image", loras, models);
  expect(mixed.made?.model).toBe("flux-image");
  expect(names(mixed)).toEqual(["still", "unknown"]);
  expect(mixed.unfit).toBe(1);
});

test("nothing matched, or models still unread, gives no recipe and blames no LoRA", () => {
  expect(recipeFor(undefined, "image", loras, models)).toEqual({ unfit: 0 });
  expect(recipeFor(made("elsewhere"), "image", loras, models)).toEqual({ unfit: 0 });
  expect(recipeFor(made("still"), "image", loras, undefined)).toEqual({ unfit: 0 });
});
