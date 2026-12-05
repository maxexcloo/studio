import { expect, test } from "vitest";

import type { ComposerInput } from "../../../shared/generation-input";
import { loadPresetInput } from "../../../shared/generation-presets.ts";
import { type Preset, presetReplacesUnsaved } from "./presets.ts";

const defaults: ComposerInput = {
  kind: "image",
  profileId: "default-image",
  model: "default.safetensors",
  prompt: "",
  negative: "",
  width: 1024,
  height: 1024,
  steps: 20,
  cfg: 5,
  seed: "",
  count: 1,
  denoise: 0.65,
  fps: 24,
  frames: 81,
  loras: [],
  referenceAssets: [],
};
const full: Preset = { id: "full", title: "Full", input: { ...defaults, prompt: "A copper bird" } };
const promptOnly: Preset = {
  id: "prompt",
  title: "Prompt",
  parts: ["prompt"],
  input: { prompt: "A copper bird" } as ComposerInput,
};
const load = (preset: Preset, current: ComposerInput) => ({
  ...defaults,
  ...loadPresetInput(preset, current),
});

test("blank-positive drafts confirm when a full preset overwrites any unsaved content or controls", () => {
  const changes: Partial<ComposerInput>[] = [
    { steps: 40 },
    { seed: "42" },
    { profileId: "chosen-image", model: "chosen.safetensors" },
    { width: 1536 },
    { negative: "haze" },
    { referenceAssets: [{ assetId: "own-image", slot: "image", strength: 0.7 }] },
    { loras: [{ name: "detail.safetensors", strength: 0.7, enabled: true }] },
  ];
  for (const change of changes) {
    const current = { ...defaults, ...change };
    expect(
      presetReplacesUnsaved(current, load(full, current), defaults),
      JSON.stringify(change),
    ).toBe(true);
    expect(
      presetReplacesUnsaved(current, load(promptOnly, current), defaults),
      "a prompt-only load preserves the changed controls/references",
    ).toBe(false);
  }
  expect(
    presetReplacesUnsaved(defaults, load(full, defaults), defaults),
    "an untouched draft needs no confirmation",
  ).toBe(false);
});

test("confirmation follows actual overwritten fields, including omitted full-preset fields", () => {
  const current = {
    ...defaults,
    seed: "42",
    negative: "haze",
    referenceAssets: [{ assetId: "own-image", slot: "image" }],
  };
  const sameSeed: Preset = {
    id: "seed",
    title: "Seed",
    parts: ["settings"],
    input: { seed: "42" } as ComposerInput,
  };
  const otherSeed = { ...sameSeed, input: { seed: "7" } as ComposerInput };
  expect(presetReplacesUnsaved(current, load(sameSeed, current), defaults)).toBe(false);
  expect(presetReplacesUnsaved(current, load(otherSeed, current), defaults)).toBe(true);
  const stepsOnly = { ...sameSeed, input: { steps: 30 } as ComposerInput };
  expect(
    presetReplacesUnsaved(current, load(stepsOnly, current), defaults),
    "declaring Settings does not overwrite an absent seed field",
  ).toBe(false);
  const sparseFull = { ...full, input: { prompt: "A bird" } as ComposerInput };
  expect(
    presetReplacesUnsaved(current, load(sparseFull, current), defaults),
    "a full preset clears omitted fields through input defaults",
  ).toBe(true);
  expect(load(promptOnly, current).referenceAssets).toStrictEqual(current.referenceAssets);
});

test("saved values are safe to replace, while edits outside a partial saved preset remain unsaved", () => {
  const saved: Preset = { ...full, input: { ...defaults, seed: "42", negative: "haze" } };
  expect(presetReplacesUnsaved(saved.input, load(full, saved.input), defaults, saved)).toBe(false);
  const edited = { ...saved.input, seed: "99" };
  expect(presetReplacesUnsaved(edited, load(full, edited), defaults, saved)).toBe(true);
  expect(presetReplacesUnsaved(edited, load(promptOnly, edited), defaults, saved)).toBe(false);
  const partialSaved: Preset = {
    ...promptOnly,
    input: { prompt: "A saved owl" } as ComposerInput,
  };
  const current = { ...defaults, ...partialSaved.input, negative: "haze" };
  expect(presetReplacesUnsaved(current, load(promptOnly, current), defaults, partialSaved)).toBe(
    false,
  );
  expect(presetReplacesUnsaved(current, load(full, current), defaults, partialSaved)).toBe(true);
});

test("display metadata changes do not count as overwritten work", () => {
  const current = { ...defaults, profileName: "Renamed Model", referenceDetails: [] };
  expect(presetReplacesUnsaved(current, load(full, current), defaults)).toBe(false);
});
