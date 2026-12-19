import { expect, test } from "vitest";

import { suits } from "./civitai-base";

test("a base model suits a model that takes its name or a variant of it", () => {
  expect(suits("Krea 2", "Krea 2")).toBe(true);
  expect(suits("Krea 2 Turbo", "Krea 2")).toBe(true);
  expect(suits("ZImageTurbo", "Z-Image")).toBe(true);
  expect(suits("SDXL 1.0", "SDXL")).toBe(true);
  expect(suits("Qwen 2.1", "Qwen 2")).toBe(false);
  expect(suits("Krea 2", "Krea 2 Turbo")).toBe(false);
  expect(suits("Illustrious", "SDXL")).toBe(false);
});
