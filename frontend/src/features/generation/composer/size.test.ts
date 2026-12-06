import { expect, test } from "vitest";

import { fits, limitSize, maxSize, sizeOf } from "./size";

test("sizes follow a model's side multiple and largest image", () => {
  expect(sizeOf("1:1", "1K", 64)).toBe("1024x1024");
  expect(sizeOf("16:9", "1K", 64)).toBe("1344x768");
  expect(fits("1024x1024", 1024 * 1024)).toBe(true);
  expect(fits("1024x1040", 1024 * 1024)).toBe(false);
  expect(fits("1024x1040", undefined)).toBe(true);
  // A custom size snaps down to the multiple and shrinks, keeping its shape, to fit.
  expect(limitSize(1000, 1000, 64)).toBe("960x960");
  expect(limitSize(2048, 1024, 16, 256 * 256)).toBe("352x176");
  expect(maxSize(4096 * 4096)).toBe("4K");
  expect(maxSize(3000 * 3000)).toBe("2K");
  expect(maxSize(256 * 256)).toBe("256 px");
});
