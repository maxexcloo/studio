import { expect, test } from "vitest";

import { modelKeyName } from "./profiles.ts";

test("a recorded model file or removed profile reads as words, without its kind or quantisation", () => {
  expect(modelKeyName("z_image_turbo_int8_convrot.safetensors")).toBe("Z Image Turbo");
  expect(modelKeyName("krea-2-turbo-fp8.rad")).toBe("Krea 2 Turbo");
  expect(modelKeyName("moss-image-sft-turbo-bf16dit")).toBe("Moss Image Sft Turbo");
  expect(modelKeyName("custom:bento-image-boogu-edit-turbo")).toBe("Boogu Edit Turbo");
});
