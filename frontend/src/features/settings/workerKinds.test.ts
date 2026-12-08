import { expect, test } from "vitest";

import { kindOf } from "./workerKinds";

test("A model files under the kind its card states, an upscaler under Upscalers", () => {
  const restoration = { capabilities: { image_upscale: true, upscale_scales: [1, 2, 4] } };
  expect(kindOf({ card: {}, capabilities: { kind: "image" } })).toBe("Images");
  expect(kindOf({ card: restoration, capabilities: { kind: "unknown" } })).toBe("Upscalers");
  expect(kindOf({ card: {}, capabilities: { kind: "unknown" } })).toBe("Other");
});
