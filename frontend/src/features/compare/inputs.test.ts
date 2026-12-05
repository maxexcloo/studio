import { expect, test } from "vitest";

import type { ComposerInput } from "../../../shared/generation-input";
import type { ReferenceAsset } from "../../../shared/media";
import type { Profile } from "../../../shared/profiles";
import type { Draft } from "../generation/GenerationProvider";
import { generationInput } from "../generation/payload.ts";
import {
  draftVariants,
  loraInputs,
  loraVariantCount,
  setVariants,
  variantLabels,
} from "./inputs.ts";

const input: ComposerInput = {
  kind: "image",
  profileId: "custom:exact",
  prompt: "A fox",
  negative: "blur",
  width: 1024,
  height: 768,
  steps: 8,
  cfg: 1,
  seed: "725",
  count: 1,
  denoise: 0.65,
  fps: 24,
  frames: 81,
  loras: [{ name: "support.safetensors", strength: 0.7, enabled: true, triggers: false }],
  referenceAssets: [
    { slot: "outfit", assetId: "account-outfit" },
    { slot: "character", assetId: "account-character" },
  ],
};

test("LoRA comparisons add candidates to an existing stack without changing its settings or references", () => {
  const variants = loraInputs(input, {
    axis: "LoRA",
    loras: [
      { name: "first.safetensors", strengths: [0.8] },
      { name: "second.safetensors", strengths: [1.2] },
    ],
    without: true,
  });
  expect(variants.length).toBe(3);
  expect(variants[0]).toStrictEqual(input);
  for (const variant of variants) {
    expect({ ...variant, loras: input.loras }).toStrictEqual(input);
    expect(variant.loras[0]).toBe(input.loras[0]);
  }
  expect(variants.slice(1).map((variant) => variant.loras[1].name)).toStrictEqual([
    "first.safetensors",
    "second.safetensors",
  ]);
  expect(input.loras.map((lora) => lora.name)).toStrictEqual(["support.safetensors"]);
});

test("mixed strength comparisons keep enabled adapters and their trigger choices", () => {
  const compare = {
    axis: "LoRA Strength" as const,
    mix: true,
    loras: [
      { name: "new.safetensors", strengths: [0.6, 1] },
      { name: "support.safetensors", strengths: [1.2, 1.8] },
    ],
    without: true,
  };
  const disabled = { name: "disabled.safetensors", strength: 1, enabled: false };
  const variants = loraInputs({ ...input, loras: [...input.loras, disabled] }, compare);
  expect(variants.length).toBe(5);
  expect(variants[0].loras).toStrictEqual([]);
  expect(
    variants.slice(1).map((variant) => variant.loras.map(({ strength }) => strength)),
  ).toStrictEqual([
    [0.6, 1.2],
    [0.6, 1.8],
    [1, 1.2],
    [1, 1.8],
  ]);
  expect(variants.slice(1).every((variant) => variant.loras[1].triggers === false)).toBeTruthy();
  for (const variant of variants) expect({ ...variant, loras: input.loras }).toStrictEqual(input);
  const over = {
    ...compare,
    loras: compare.loras.map((lora) => ({ ...lora, strengths: [1, 2, 3, 4, 5, 6] })),
  };
  expect(loraVariantCount(over)).toBe(37);
  expect(loraInputs(input, over)).toStrictEqual([]);
});

test("comparison names list active LoRAs only, with a title for the baseline", () => {
  const names = { profile: () => "Model", lora: (name: string) => name };
  const variants = [
    [],
    [{ name: "First", strength: 0.8, enabled: true }],
    [
      { name: "First", strength: 0, enabled: true },
      { name: "Second", strength: 1.2, enabled: true },
      { name: "Disabled", strength: 1.1, enabled: false },
    ],
  ].map((loras) => ({ input: { ...input, loras }, references: [] }));
  expect(variantLabels(variants, names)).toStrictEqual([
    "Without Selected LoRAs",
    "First 0.8",
    "Second 1.2",
  ]);
});

test("every variant runs on the draft's settings, changing only what is compared", () => {
  const model = (from: ComposerInput, profileId: string) => ({ ...from, profileId, steps: 4 });
  const draft = (changed: Partial<ComposerInput>, compare: object) => ({
    input: { ...input, ...changed },
    references: [],
    compare: compare as never,
  });
  const wide = { width: 1216, height: 832 };
  const seeds = draftVariants(draft(wide, { axis: "Seed", seeds: ["8", "9"] }), model);
  expect(seeds.map((variant) => variant.input.seed)).toStrictEqual(["725", "8", "9"]);
  for (const variant of seeds)
    expect({ ...variant.input, seed: input.seed }).toStrictEqual({ ...input, ...wide });
  const prompts = draftVariants(draft({ prompt: "A fox\n\nA bird" }, { axis: "Prompt" }), model);
  expect(prompts.map((variant) => variant.input.prompt)).toStrictEqual(["A fox", "A bird"]);
  for (const variant of prompts)
    expect({ ...variant.input, prompt: input.prompt }).toStrictEqual(input);
  const models = draftVariants(draft(wide, { axis: "Model", profileIds: ["other"] }), model);
  expect(
    models.map((variant) => [variant.input.profileId, variant.input.width, variant.input.prompt]),
  ).toStrictEqual([
    ["custom:exact", 1216, "A fox"],
    ["other", 1216, "A fox"],
  ]);
});

test("set variants keep only what sets them apart, so later edits reach every one", () => {
  const base: Draft = { input, references: [], sessionId: "", operation: "image" };
  const set = setVariants(base, [
    { input, references: [] },
    { input: { ...input, seed: "9", prompt: "A bird" }, references: [] },
  ]);
  const edited = { ...set, input: { ...set.input, width: 640, steps: 30 } };
  const variants = draftVariants(edited, () => undefined);
  expect(
    variants.map((variant) => [variant.input.seed, variant.input.prompt, variant.input.width]),
  ).toStrictEqual([
    ["725", "A fox", 640],
    ["9", "A bird", 640],
  ]);
  expect(variants.every((variant) => variant.input.steps === 30)).toBeTruthy();
  expect(setVariants(base, [{ input, references: [] }]).compare).toBeUndefined();
});

test("comparison drafts preserve reference placement, strength and order", () => {
  const portrait: ReferenceAsset = {
    id: "portrait",
    name: "Portrait",
    thumbnailUrl: "",
    width: 512,
    height: 512,
    slot: "identity",
    strength: 0.4,
  };
  const layout = { ...portrait, id: "layout", name: "Layout", slot: "layout" };
  const base: Draft = { input, references: [portrait, layout], sessionId: "", operation: "image" };
  const recipes = [
    [portrait, layout],
    [{ ...portrait, slot: "style" }, layout],
    [{ ...portrait, strength: 0.8 }, layout],
    [layout, portrait],
  ];
  const staged = setVariants(
    base,
    recipes.map((references) => ({ input, references })),
  );
  const variants = draftVariants(staged, () => undefined);
  expect(variants.map(({ references }) => references)).toStrictEqual(recipes);
  expect(
    variants.map(
      ({ input, references }) => generationInput(input, undefined, references).referenceAssets,
    ),
  ).toStrictEqual(
    recipes.map((references) =>
      references.map(({ id, slot, strength }) => ({ assetId: id, slot, strength })),
    ),
  );
});

test("provider resolution comparisons send their exact enum values and label each variant", () => {
  const sizes = ["1k", "2k"];
  const provider: Profile = {
    capabilities: {},
    defaults: { width: input.width, height: input.height },
    family: "image",
    id: input.profileId,
    kind: "image",
    label: "Provider Model",
    model: "model",
    options: { resolutions: sizes },
    workflow: "workflow",
  };
  const variants = draftVariants(
    {
      input,
      references: [],
      compare: { axis: "Resolution", sizes, native: true },
    },
    () => undefined,
  );
  const payloads = variants.map(({ input, references }) =>
    generationInput(input, provider, references),
  );
  expect(
    payloads.map(({ resolution, resolutionTier, width, height }) => ({
      resolution,
      resolutionTier,
      width,
      height,
    })),
  ).toStrictEqual(
    sizes.map((resolution) => ({
      resolution,
      resolutionTier: undefined,
      width: input.width,
      height: input.height,
    })),
  );
  expect(
    variantLabels(variants, { profile: () => provider.label, lora: (name) => name }),
  ).toStrictEqual(["1K", "2K"]);
});

test("variant labels show native pixel sizes that differ", () => {
  const names = { profile: () => "Same Model", lora: (name: string) => name };
  const native = [1024, 2048].map((size) => ({
    input: { ...input, width: size, height: size },
    references: [],
  }));
  expect(variantLabels(native, names)).toStrictEqual(["1024×1024", "2048×2048"]);
});
