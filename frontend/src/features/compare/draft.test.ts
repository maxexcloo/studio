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
