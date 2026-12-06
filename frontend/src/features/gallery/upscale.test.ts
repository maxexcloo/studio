import { expect, test } from "vitest";

import { sizeLabel } from "./upscale";

test("upscale sizes read as the composer's 2K and 4K", () => {
  expect(sizeLabel(2048)).toBe("2K");
  expect(sizeLabel(4096)).toBe("4K");
  expect(sizeLabel(3000)).toBe("3000 px");
});
