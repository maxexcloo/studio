import { flush } from "solid-js";
import { expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("localStorage", {
  getItem: () => null,
  setItem() {},
  removeItem() {},
});
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0 });

const { draft, shelf, undoDraft, updateDraft } = await import("../composer/draft/draft");
const { comparisonDraft } = await import("./draft");

test("comparisonDraft keeps a LoRA comparison axis", () => {
  comparisonDraft({
    prompt: "a portrait",
    variants: [
      { kind: "image", model: "flux", settings: { loras: [{ name: "style", strength: 0.4 }] } },
      { kind: "image", model: "flux", settings: { loras: [{ name: "style", strength: 0.8 }] } },
    ],
  });
  flush();
  expect(draft().compare).toEqual({
    axis: "lora",
    values: [],
    loras: [{ name: "style", values: ["0.4", "0.8"] }],
    without: false,
    mix: false,
  });
});

test("comparisonDraft sets a matrix up again with its prompts, models and images each", () => {
  const variant = (model: string, seed: number, prompt?: string) => ({
    kind: "image",
    model,
    settings: { seed, prompt },
  });
  comparisonDraft({
    prompt: "a gum tree",
    variants: [
      variant("moss", 1),
      variant("fern", 1),
      variant("moss", 1, "a wattle"),
      variant("fern", 1, "a wattle"),
      variant("moss", 2),
    ],
  });
  flush();
  expect(draft().compare).toEqual({
    axis: "matrix",
    values: ["a gum tree", "a wattle"],
    models: ["moss", "fern"],
    count: 2,
    scout: true,
  });
});

test("comparisonDraft brings an edit's own picture, LoRAs and settings, and shelves the draft it replaces", () => {
  updateDraft({
    prompt: "my own words",
    references: [7],
    loras: [{ name: "mine", strength: 1, enabled: true }],
    quality: "low",
  });
  flush();
  const settings = {
    references: [{ id: 42, role: "reference" }],
    loras: [{ name: "style", strength: 0.4, triggers: ["ink"] }],
    strength: 0.6,
    size: "1536x1024",
    resolution: "2K",
    background: "transparent",
  };
  comparisonDraft({
    prompt: "make it night",
    variants: [
      { kind: "image", model: "flux", settings },
      { kind: "image", model: "moss", settings },
    ],
  });
  flush();
  expect(draft()).toMatchObject({
    prompt: "make it night",
    references: [42],
    loras: [{ name: "style", strength: 0.4, triggers: ["ink"], enabled: true }],
    strength: 0.6,
    size: "1536x1024",
    aspect: "3:2",
    resolution: "2K",
    transparent: true,
    compare: { axis: "model", values: ["flux", "moss"] },
  });
  expect(draft().quality).toBeUndefined();
  expect(shelf.image[0]?.prompt).toBe("my own words");
  undoDraft();
  flush();
  expect(draft()).toMatchObject({ prompt: "my own words", references: [7], quality: "low" });
});
