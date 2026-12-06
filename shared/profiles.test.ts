import assert from "node:assert/strict";
import test from "node:test";

import { loraJob, modelKeyName } from "./profiles.ts";

test("a recorded model file or removed profile reads as words, without its kind or quantisation", () => {
  assert.equal(modelKeyName("z_image_turbo_int8_convrot.safetensors"), "Z Image Turbo");
  assert.equal(modelKeyName("krea-2-turbo-fp8.rad"), "Krea 2 Turbo");
  assert.equal(modelKeyName("moss-image-sft-turbo-bf16dit"), "Moss Image Sft Turbo");
  assert.equal(modelKeyName("custom:bento-image-boogu-edit-turbo"), "Boogu Edit Turbo");
});

test("a LoRA's job reads from its catalogue type and role, else its name, title and tags", () => {
  assert.equal(loraJob("Realistic Snapshot.safetensors"), "enhancer");
  assert.equal(loraJob("x.safetensors", { title: "Skin Detail" }), "enhancer");
  assert.equal(loraJob("Hyperrealism.safetensors"), "enhancer");
  assert.equal(loraJob("x.safetensors", { tags: ["photorealistic"] }), "enhancer");
  assert.equal(loraJob("flux-turbo-8steps.safetensors"), "speed");
  assert.equal(loraJob("x.safetensors", { role: "acceleration" }), "speed");
  assert.equal(loraJob("ink.safetensors", { type: "style" }), "style");
  // A character or concept does its own job, whatever its tags.
  assert.equal(loraJob("x.safetensors", { type: "character", tags: ["realistic"] }), undefined);
  assert.equal(loraJob("fox.safetensors"), undefined);
});
