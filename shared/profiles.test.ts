import assert from "node:assert/strict";
import test from "node:test";

import { modelKeyName } from "./profiles.ts";

test("a recorded model file or removed profile reads as words, without its kind or quantisation", () => {
  assert.equal(modelKeyName("z_image_turbo_int8_convrot.safetensors"), "Z Image Turbo");
  assert.equal(modelKeyName("krea-2-turbo-fp8.rad"), "Krea 2 Turbo");
  assert.equal(modelKeyName("moss-image-sft-turbo-bf16dit"), "Moss Image Sft Turbo");
  assert.equal(modelKeyName("custom:bento-image-boogu-edit-turbo"), "Boogu Edit Turbo");
});
