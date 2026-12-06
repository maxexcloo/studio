import type { StoreMedia } from "studio-web/types";
import { expect, test } from "vitest";

import type { Profile } from "../generation/composer/models";
import { metaLine } from "./MediaDetailsRows";

const item = {
  height: 1024,
  kind: "image",
  model: "kroma",
  params: { num_inference_steps: 4 },
  width: 1024,
} as unknown as StoreMedia;

test("the viewer's subtitle names steps once", () => {
  const named = (name: string) => [{ id: "kroma", name }] as unknown as Profile[];
  expect(metaLine(item, named("Kroma v0.3.1 DMD · 4 Steps"))).toBe(
    "Kroma v0.3.1 DMD · 4 Steps · 1024 × 1024",
  );
  expect(metaLine(item, named("Kroma"))).toBe("Kroma · 4 Steps · 1024 × 1024");
});
