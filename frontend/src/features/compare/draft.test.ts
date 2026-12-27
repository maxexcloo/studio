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

const { draft } = await import("../composer/draft");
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
