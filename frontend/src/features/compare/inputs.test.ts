import assert from "node:assert/strict";
import test from "node:test";

import type { ComposerInput } from "../../../../shared/generation-input";
import type { ReferenceAsset } from "../../../../shared/media";
import type { Profile } from "../../../../shared/profiles";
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
  assert.equal(variants.length, 3);
  assert.deepEqual(variants[0], input);
  for (const variant of variants) {
    assert.deepEqual({ ...variant, loras: input.loras }, input);
    assert.equal(variant.loras[0], input.loras[0]);
  }
  assert.deepEqual(
    variants.slice(1).map((variant) => variant.loras[1].name),
    ["first.safetensors", "second.safetensors"],
  );
  assert.deepEqual(
    input.loras.map((lora) => lora.name),
    ["support.safetensors"],
  );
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
  assert.equal(variants.length, 5);
  assert.deepEqual(variants[0].loras, []);
  assert.deepEqual(
    variants.slice(1).map((variant) => variant.loras.map(({ strength }) => strength)),
    [
      [0.6, 1.2],
      [0.6, 1.8],
      [1, 1.2],
      [1, 1.8],
    ],
  );
  assert.ok(variants.slice(1).every((variant) => variant.loras[1].triggers === false));
  for (const variant of variants) assert.deepEqual({ ...variant, loras: input.loras }, input);
  const over = {
    ...compare,
    loras: compare.loras.map((lora) => ({ ...lora, strengths: [1, 2, 3, 4, 5, 6] })),
  };
  assert.equal(loraVariantCount(over), 37);
  assert.deepEqual(loraInputs(input, over), []);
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
  assert.deepEqual(variantLabels(variants, names), [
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
  assert.deepEqual(
    seeds.map((variant) => variant.input.seed),
    ["725", "8", "9"],
  );
  for (const variant of seeds)
    assert.deepEqual({ ...variant.input, seed: input.seed }, { ...input, ...wide });
  const prompts = draftVariants(draft({ prompt: "A fox\n\nA bird" }, { axis: "Prompt" }), model);
  assert.deepEqual(
    prompts.map((variant) => variant.input.prompt),
    ["A fox", "A bird"],
  );
  for (const variant of prompts)
    assert.deepEqual({ ...variant.input, prompt: input.prompt }, input);
  const models = draftVariants(draft(wide, { axis: "Model", profileIds: ["other"] }), model);
  assert.deepEqual(
    models.map((variant) => [variant.input.profileId, variant.input.width, variant.input.prompt]),
    [
      ["custom:exact", 1216, "A fox"],
      ["other", 1216, "A fox"],
    ],
  );
});

test("set variants keep only what sets them apart, so later edits reach every one", () => {
  const base: Draft = { input, references: [], sessionId: "", operation: "image" };
  const set = setVariants(base, [
    { input, references: [] },
    { input: { ...input, seed: "9", prompt: "A bird" }, references: [] },
  ]);
  const edited = { ...set, input: { ...set.input, width: 640, steps: 30 } };
  const variants = draftVariants(edited, () => undefined);
  assert.deepEqual(
    variants.map((variant) => [variant.input.seed, variant.input.prompt, variant.input.width]),
    [
      ["725", "A fox", 640],
      ["9", "A bird", 640],
    ],
  );
  assert.ok(variants.every((variant) => variant.input.steps === 30));
  assert.equal(setVariants(base, [{ input, references: [] }]).compare, undefined);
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
  assert.deepEqual(
    variants.map(({ references }) => references),
    recipes,
  );
  assert.deepEqual(
    variants.map(
      ({ input, references }) => generationInput(input, undefined, references).referenceAssets,
    ),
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
  assert.deepEqual(
    payloads.map(({ resolution, resolutionTier, width, height }) => ({
      resolution,
      resolutionTier,
      width,
      height,
    })),
    sizes.map((resolution) => ({
      resolution,
      resolutionTier: undefined,
      width: input.width,
      height: input.height,
    })),
  );
  assert.deepEqual(
    variantLabels(variants, { profile: () => provider.label, lora: (name) => name }),
    ["1K", "2K"],
  );
});

test("variant labels show native pixel sizes that differ", () => {
  const names = { profile: () => "Same Model", lora: (name: string) => name };
  const native = [1024, 2048].map((size) => ({
    input: { ...input, width: size, height: size },
    references: [],
  }));
  assert.deepEqual(variantLabels(native, names), ["1024×1024", "2048×2048"]);
});
