import { expect, test } from "vitest";

import { draftSize, fits, limitSize, maxSize, namedSize, sizeLabel, sizeOf } from "./size";

test("sizes follow a model's side multiple and largest image", () => {
  expect(sizeOf("1:1", "1K", 64)).toBe("1024x1024");
  expect(sizeOf("16:9", "1K", 64)).toBe("1344x768");
  expect(fits("1024x1024", 1024 * 1024)).toBe(true);
  expect(fits("1024x1040", 1024 * 1024)).toBe(false);
  expect(fits("1024x1040", undefined)).toBe(true);
  // A custom size snaps down to the multiple and shrinks, keeping its shape, to fit.
  expect(limitSize(1000, 1000, 64)).toBe("960x960");
  expect(limitSize(2048, 1024, 16, 256 * 256)).toBe("352x176");
  // A draft is about one megapixel in the current shape.
  expect(draftSize(undefined)).toBe("1024x1024");
  expect(draftSize("2048x1152", 64)).toBe("1344x768");
  expect(draftSize("2048x2048", 64, 512 * 512)).toBe("512x512");
  expect(maxSize(4096 * 4096)).toBe("4K");
  expect(maxSize(3000 * 3000)).toBe("2K");
  expect(maxSize(256 * 256)).toBe("256 px");
});

test("video sizes read as an aspect at a short-edge resolution", () => {
  expect(sizeOf("9:16", "720p")).toBe("720x1280");
  expect(sizeLabel("1280x720", "video")).toBe("16:9 · 720p");
  expect(sizeLabel("1344x768", "video")).toBe("1344 × 768");
  // Video offers the five usual aspects, not 3:2 or 2:3.
  expect(namedSize(sizeOf("3:2", "720p"), "video")).toBeUndefined();
});
