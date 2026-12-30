import { expect, test } from "vitest";

import { softness } from "./softness";

test("a repair's edge suits the picture it reads", () => {
  expect(softness({ width: 64, height: 48 })).toBe(1);
  expect(softness({ width: 1536, height: 1024 })).toBe(15);
  expect(softness({ width: 1024, height: 1024, upscaleWidth: 2048 })).toBe(31);
  expect(softness({ width: 8000, height: 6000 })).toBe(64);
});
