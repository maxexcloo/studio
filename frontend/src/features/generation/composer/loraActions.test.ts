import { expect, test } from "vitest";

import { fitsFamily } from "./loraActions";

test("A LoRA fits its own family however it is spelt, and one of no family fits any", () => {
  expect(fitsFamily("qwen_image_21", "Qwen-Image 21")).toBe(true);
  expect(fitsFamily("krea2", "flux3")).toBe(false);
  // Live lists LoRAs whose Library record names no family; they show under every model.
  expect(fitsFamily(undefined, "flux3")).toBe(true);
});
