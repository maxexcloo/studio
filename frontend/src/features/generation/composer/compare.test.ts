import { expect, test } from "vitest";

import { comparisonVariants } from "./compare";
import { emptyDraft } from "./draft";
import type { LoraInfo } from "./loraData";
import type { Profile } from "./models";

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
  expect(first).toMatchObject({ guidance_scale: 1, num_inference_steps: 4, size: "2048x2048" });
  expect(second).toMatchObject({ loras: ["film:0.8"], seed: 7, size: "2048x2048" });
  expect(third).toMatchObject({ loras: ["ink:1"], seed: 7 });
  for (const settings of [second, third]) {
    expect(settings).not.toHaveProperty("num_inference_steps");
    expect(settings).not.toHaveProperty("guidance_scale");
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
