import { expect, test } from "vitest";

import { ASPECTS, askedSize, dimensions, TIERS } from "./profile";

test("a clip's size reads as its shape and resolution, never pixels its model may not make", () => {
  for (const { name, pixels } of TIERS.video)
    for (const aspect of ASPECTS.video) {
      const { w, h } = dimensions(aspect, pixels);
      expect(askedSize("video", `${w}x${h}`)).toBe(`${aspect} · ${name}`);
    }
  expect(askedSize("video", "1344x768")).toBe("16:9 · 768p");
  expect(askedSize("video", "752x1344")).toBe("9:16 · 752p");
  expect(askedSize("image", "1344x768")).toBe("1344 × 768");
});
