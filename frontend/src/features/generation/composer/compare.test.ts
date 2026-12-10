import type { Profile } from "studio-web";
import { expect, test } from "vitest";

import { comparisonRun, comparisonVariants, strengthChoices } from "./compare";
import { emptyDraft } from "./draft";
import type { LoraInfo } from "./loraData";

const model = (id: string, family: string, maxPixels?: number): Profile => ({
  audio: false,
  cloud: false,
  color: "",
  defaults: {},
  family,
  frames: { end: false, start: false },
  group: "",
  id,
  edit: false,

  inpaint: false,
  unknown: false,
  kind: "image",
  loras: true,
  maxPixels,
  name: id,
  negative: false,
  references: 0,
  samplers: [],
  status: "",
  videoReferences: 0,
});

const lora = (name: string, family: string): [string, LoraInfo] => [
  name,
  { description: "", family, hidden: false, name, triggers: [] },
];

test("each model in a Model comparison keeps only its own family's LoRAs and its own steps", () => {
  const turbo = model("krea-turbo", "krea2");
  const krea = model("krea", "krea2");
  const flux = model("flux", "flux3", 1024 * 1024);
  const draft = {
    ...emptyDraft("image"),
    compare: {
      axis: "model" as const,
      loras: [],
      mix: false,
      models: ["krea", "flux"],
      seeds: 4,
      sizes: [],
      without: true,
    },
    loras: [
      { enabled: true, name: "film", strength: 0.8, triggers: true },
      { enabled: true, name: "ink", strength: 1, triggers: true },
    ],
    prompt: "An apple",
    settings: { guidance_scale: 1, num_inference_steps: 4, seed: 7, size: "2048x2048" },
  };
  const catalogue = new Map([lora("film", "Krea 2"), lora("ink", "flux3")]);
  const [first, second, third] = comparisonVariants(
    draft,
    turbo,
    [turbo, krea, flux],
    catalogue,
  ).map((variant) => variant.settings);
  expect(first).toMatchObject({ guidance: 1, steps: 4, size: "2048x2048" });
  expect(second).toMatchObject({
    loras: [{ name: "film", strength: 0.8 }],
    seed: 7,
    size: "2048x2048",
  });
  expect(third).toMatchObject({ loras: [{ name: "ink", strength: 1 }], seed: 7 });
  for (const settings of [second, third]) {
    expect(settings).not.toHaveProperty("steps");
    expect(settings).not.toHaveProperty("guidance");
  }
  expect(third).not.toHaveProperty("size");
});

test("a Resolution comparison runs only the sizes the model makes", () => {
  const flux = model("flux", "flux3", 2048 * 2048);
  const sizes = ["1024x1024", "2048x2048", "4096x4096"];
  const draft = {
    ...emptyDraft("image"),
    compare: {
      axis: "size" as const,
      loras: [],
      mix: false,
      models: [],
      seeds: 4,
      sizes,
      without: true,
    },
  };
  const variants = comparisonVariants(draft, flux, [flux], new Map());
  expect(variants.map((variant) => variant.settings?.size)).toEqual(["1024x1024", "2048x2048"]);
});

test("LoRA strengths to compare span the LoRA's own range, never 0", () => {
  expect(strengthChoices({ ...lora("film", "")[1], range: [0.5, 1.2], strength: 0.8 })).toEqual([
    0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2,
  ]);
  expect(strengthChoices(undefined)).toEqual([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
});

test("a comparison names the variant whose model can't take the draft's references", () => {
  const editor = { ...model("editor", "krea2"), references: 2 };
  const plain = model("plain", "krea2");
  const draft = {
    ...emptyDraft("image"),
    compare: {
      axis: "model" as const,
      loras: [],
      mix: false,
      models: ["plain"],
      seeds: 4,
      sizes: [],
      without: true,
    },
    prompt: "An apple",
    references: [{ id: 1, role: "reference" as const }],
  };
  expect(comparisonRun(draft, editor, [editor, plain], new Map()).blockedReason).toBe(
    "plain: This model can't use every reference.",
  );
});
