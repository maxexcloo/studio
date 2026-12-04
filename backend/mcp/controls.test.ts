import assert from "node:assert/strict";
import test from "node:test";

import { aspectPresets } from "../providers/profiles.ts";
import {
  assertAdjustable,
  cfgIgnoresNegative,
  fitSize,
  mcpControls,
  mcpLoras,
  prepareLoras,
  resolveLoraName,
  varyLoras,
} from "./controls.ts";

test("MCP variations stay inside a LoRA's narrow strength range", () => {
  const name = "style.safetensors";
  const infos = { [name]: { strengthRange: { min: 0.72, max: 0.74, default: 0.73 } } };
  const stack = [{ name, strength: 0.73 }];
  assert.deepEqual(
    [0, 1, 2].map((position) => varyLoras(stack, infos, position)[0].strength),
    [0.73, 0.725, 0.735],
  );
});

const profile = {
  id: "image:sdxl",
  label: "SDXL",
  kind: "image" as const,
  family: "sdxl",
  workflow: "family:sdxl",
  capabilities: {
    negativePrompt: true,
    cfg: true,
    steps: true,
    seed: true,
    sampler: true,
    scheduler: true,
    lora: true,
  },
  constraints: {
    width: { min: 256, max: 4096 },
    height: { min: 256, max: 4096 },
    steps: { min: 1, max: 150 },
    cfg: { min: 0, max: 30 },
  },
  defaults: { width: 1024, height: 1024, steps: 25, cfg: 7, sampler: "euler", scheduler: "karras" },
  options: {
    samplers: ["euler", "dpmpp_2m"],
    schedulers: ["karras", "normal"],
    loras: ["style.safetensors"],
  },
  mediaInputs: [],
};

test("adjustable controls omit fixed, single-option and unsupported Generate arguments", () => {
  const controls = mcpControls(profile);
  assert.deepEqual(Object.keys(controls), [
    "aspect",
    "resolution",
    "count",
    "seed",
    "steps",
    "cfg",
    "negative_prompt",
    "sampler",
    "scheduler",
    "loras",
    "upscale_quality",
    "face_detail",
  ]);
  const turbo = mcpControls({
    ...profile,
    capabilities: { ...profile.capabilities, negativePrompt: true, sampler: false },
    constraints: { ...profile.constraints, steps: { min: 8, max: 8 }, cfg: { min: 1, max: 1 } },
    defaults: { ...profile.defaults, steps: 8, cfg: 1 },
    options: { ...profile.options, schedulers: ["simple"], loras: [] },
  });
  for (const key of ["steps", "cfg", "negative_prompt", "sampler", "scheduler", "loras"] as const)
    assert.equal(turbo[key], undefined, key);
  assert.equal(mcpControls({ ...profile, kind: "video" }).upscale_quality, undefined);
});

test("Grok's aspects report the size it draws at each resolution, in the standard order", () => {
  const presets = aspectPresets("grok-imagine-image-2.0");
  const sixteenNine = presets.find((item) => item.label === "16:9");
  assert.deepEqual(sixteenNine, {
    label: "16:9",
    value: "1280x720",
    w: 1280,
    h: 720,
    sizes: { "1k": { w: 1280, h: 720 }, "2k": { w: 2816, h: 1584 } },
  });
  const grok = { ...profile, aspectPresets: presets, options: { resolutions: ["1k", "2k"] } };
  const { aspect } = mcpControls(grok);
  const options = aspect?.options as Record<string, string>;
  assert.deepEqual(Object.keys(options), ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"]);
  assert.equal(options["3:2"], "1248×832 at 1K, 2496×1664 at 2K");
  // A video model's sizes are unknown, so its presets keep a megapixel's shape alone.
  assert.equal(aspectPresets("grok-imagine-video-1.5")[0].sizes, undefined);
});

test("negative prompts are left out with an explanation where CFG 1 ignores them", () => {
  assert.equal(cfgIgnoresNegative(1), true);
  assert.equal(cfgIgnoresNegative(0), false);
  assert.doesNotThrow(() => assertAdjustable(profile, { negative_prompt: "blurry" }));
  const atOne = assertAdjustable(
    { ...profile, defaults: { ...profile.defaults, cfg: 1 } },
    { negative_prompt: "blurry", prompts: ["a lighthouse"] },
  );
  assert.deepEqual(atOne.args, { prompts: ["a lighthouse"] });
  assert.match(
    atOne.ignored,
    /negative_prompt was left out: it has no effect at cfg 1.*cfg above 1 \(up to 30\)/,
  );
  assert.doesNotThrow(() =>
    assertAdjustable(
      { ...profile, defaults: { ...profile.defaults, cfg: 1 } },
      { negative_prompt: "blurry", cfg: 5 },
    ),
  );
  assert.doesNotThrow(
    () =>
      assertAdjustable(
        { ...profile, capabilities: { ...profile.capabilities, negativePrompt: false } },
        { negative_prompt: "" },
      ),
    "an empty negative is harmless",
  );
  assert.throws(
    () => assertAdjustable(profile, { sampler: "heun" }),
    /Choose sampler from: euler, dpmpp_2m/,
  );
  assert.throws(() => assertAdjustable(profile, { steps: 200 }), /Choose steps from 1 to 150/);
});

test("LoRA discovery indexes compatible optional effects compactly and bounds looked-up details", () => {
  const infos = {
    "styles/ink.safetensors": {
      families: ["sdxl"],
      base: "SDXL",
      title: "Ink Wash Painting",
      triggers: ["inkstyle", "wash"],
      description: "x".repeat(1000),
      sourceUrl: "https://example.test/style",
    },
    "lora_1234_v2.safetensors": {
      families: ["sdxl"],
      title: "Brutalist Concrete Architecture Photography LoRA by someone",
      triggers: ["lora"],
      strengthRange: { min: 0, max: 1.5, step: 0.1, default: 1.1 },
    },
    "PixelArtRedmond.safetensors": {
      families: ["sdxl"],
      title: "Pixel Art Redmond",
      triggers: ["pixel art"],
    },
    "speed.safetensors": { families: ["sdxl"], role: "acceleration" as const },
    "flux.safetensors": { families: ["flux"] },
  };
  const subject = { ...profile, options: { loras: Object.keys(infos) } };
  const { loras, total } = mcpLoras(subject, infos);
  assert.equal(total, 3);
  // A descriptive name needs no hint; a cryptic one gets the title's other words, at most 40 characters.
  // A trigger the name already spells out is left out too.
  assert.deepEqual(loras, [
    "lora_1234_v2 — Brutalist Concrete Architecture Photogr…",
    "PixelArtRedmond",
    "ink — Wash Painting [inkstyle]",
  ]);
  // Liked lead and disliked trail, each alphabetical.
  const ratings = { "styles/ink.safetensors": "liked", "lora_1234_v2.safetensors": "disliked" };
  assert.deepEqual(
    (mcpLoras(subject, infos, { ratings }).loras as string[]).map((line) => line.split(" ")[0]),
    ["ink", "PixelArtRedmond", "lora_1234_v2"],
  );
  const detailed = mcpLoras(subject, infos, { query: "ink" });
  const detail = detailed.loras[0];
  assert.ok(typeof detail === "object");
  assert.equal(detail.description?.length, 280);
  assert.deepEqual(detail.strength, { recommended: 1, min: 0, max: 2 });
  const named = mcpLoras(subject, infos, { names: ["LORA_1234_V2"] }).loras[0];
  assert.ok(typeof named === "object");
  assert.deepEqual(named.strength, {
    recommended: 1.1,
    min: 0,
    max: 1.5,
  });
  assert.deepEqual(mcpLoras({ ...profile, capabilities: { lora: false } }, infos), {
    loras: [],
    total: 0,
  });
  // Lookups return at most five full entries; further matches stay in the compact form.
  const many = Object.fromEntries(
    Array.from({ length: 8 }, (_, index) => [
      `glow-${index}.safetensors`,
      { families: ["sdxl"], title: `Glow ${index}` },
    ]),
  );
  const capped = mcpLoras({ ...profile, options: { loras: Object.keys(many) } }, many, {
    query: "glow",
  });
  assert.equal(capped.loras.length, 5);
  assert.ok("more" in capped);
  assert.deepEqual(capped.more, ["glow-5", "glow-6", "glow-7"]);
});

test("Generate LoRA names resolve without folder, extension or case and take the recommended strength", () => {
  const infos = {
    "styles/Ink-Wash.safetensors": {
      families: ["sdxl"],
      strengthRange: { min: 0, max: 1.5, step: 0.1, default: 1.1 },
    },
  };
  const subject = { ...profile, options: { loras: Object.keys(infos) } };
  for (const name of ["styles/Ink-Wash.safetensors", "ink-wash", "Ink Wash", "styles/ink_wash"])
    assert.equal(resolveLoraName(subject, name), "styles/Ink-Wash.safetensors", name);
  // A long file name cut short resolves only while one file starts with it.
  const thighgap = "RLY-KREA2-thighgap-v1-trigger-thighgap.safetensors";
  const cut = { ...profile, options: { loras: [thighgap, "RLY-KREA2-thick-v2.safetensors"] } };
  assert.equal(resolveLoraName(cut, "RLY-KREA2-thighgap-v1"), thighgap);
  assert.equal(resolveLoraName(cut, "RLY-KREA2-th"), null);
  assert.deepEqual(
    prepareLoras(subject, infos, [{ name: "ink wash" }, { name: "Ink-Wash", strength: 0.5 }]),
    [{ name: "styles/Ink-Wash.safetensors", strength: 1.1 }],
  );
  assert.throws(
    () => prepareLoras(subject, infos, [{ name: "ink wash", strength: 2 }]),
    /supports strength 0 to 1\.5\./,
  );
  assert.deepEqual(prepareLoras(subject, infos, [{ name: "ink wash", triggers: false }]), [
    { name: "styles/Ink-Wash.safetensors", strength: 1.1, triggers: false },
  ]);
  // A LoRA the Library hides is neither offered nor run when a chat names it.
  const hidden = {
    "styles/Ink-Wash.safetensors": { ...infos["styles/Ink-Wash.safetensors"], hidden: true },
  };
  assert.throws(
    () => prepareLoras(subject, hidden, [{ name: "ink wash" }]),
    /is hidden in Studio's Library/,
  );
  assert.throws(
    () => prepareLoras(subject, infos, [{ name: "oil paint" }]),
    /^Error: No LoRA named oil paint for SDXL\. Call models with lora_query to look one up\.$/,
  );
});

test("A LoRA for another family becomes this profile's equivalent by name, or is left out with a note", () => {
  const infos = {
    "hyperCurvyBodyFor_v1.safetensors": { families: ["flux"], base: "FLUX.1" },
    "hyperCurvyBodyForSDXL_v2.safetensors": { families: ["sdxl"], base: "SDXL" },
    "neonGlow_flux.safetensors": { families: ["flux"], base: "FLUX.1" },
  };
  const subject = { ...profile, options: { loras: Object.keys(infos) } };
  const notes: string[] = [];
  assert.deepEqual(
    prepareLoras(
      subject,
      infos,
      [{ name: "hyperCurvyBodyFor_v1", strength: 0.6 }, { name: "neonGlow_flux" }],
      notes,
    ),
    [{ name: "hyperCurvyBodyForSDXL_v2.safetensors", strength: 0.6, fixed: true }],
  );
  assert.deepEqual(notes, [
    "Used hyperCurvyBodyForSDXL_v2 for hyperCurvyBodyFor_v1, its SDXL equivalent.",
    "Left out neonGlow_flux: it is for FLUX.1 and SDXL has no equivalent.",
  ]);
});

test("a distilled profile without CFG offers no cfg and leaves one out with a clear note", () => {
  const distilled = {
    ...profile,
    id: "image:tesserafine-fast",
    label: "Tesserafine Fast",
    capabilities: { ...profile.capabilities, cfg: false },
    defaults: { ...profile.defaults, cfg: 1 },
  };
  assert.equal(mcpControls(distilled).cfg, undefined);
  const left = assertAdjustable(distilled, { cfg: 3 });
  assert.deepEqual(left.args, {});
  assert.equal(
    left.ignored,
    "cfg was left out: This profile is guidance-distilled and runs at its own CFG; leave cfg out.",
  );
  // The reference mode decides on its own.
  const modes = {
    ...profile,
    imageModes: { reference: { capabilities: { ...profile.capabilities, cfg: false } } },
  };
  assert.equal(mcpControls({ ...modes, ...modes.imageModes.reference }).cfg, undefined);
  assert.ok(mcpControls(modes).cfg);
});

test("reference roles and strengths are listed only where a profile declares them", () => {
  const plain = { ...profile, mediaInputs: [{ id: "image" }] };
  assert.equal(mcpControls(plain).reference_asset_ids?.roles, undefined);
  assert.equal(mcpControls(plain).reference_strengths, undefined);
  assert.throws(
    () => assertAdjustable(plain, { reference_strengths: [1] }),
    /reference_strengths cannot be adjusted/,
  );
  const strength = { node: "3", input: "strength", min: 0, max: 2, step: 0.05, default: 0.6 };
  const controls = mcpControls({
    ...profile,
    mediaInputs: [
      { id: "start", role: "start" },
      { id: "style", role: "style", strength },
    ],
  });
  assert.deepEqual(controls.reference_asset_ids?.roles, [null, "Style"]);
  assert.deepEqual(controls.reference_strengths?.slots, {
    style: { min: 0, max: 2, step: 0.05, default: 0.6 },
  });
});

test("a size past the profile's limit shrinks onto its grid, keeping its shape", () => {
  const radiance = {
    constraints: { width: { max: 1344, step: 32 }, height: { max: 1344, step: 32 } },
  };
  assert.deepEqual(fitSize(radiance, 2048, 1152), { width: 1344, height: 736 });
  assert.equal(fitSize(radiance, 1344, 768), null);
  assert.equal(fitSize({}, 4096, 4096), null);
});
