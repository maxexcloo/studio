import { expect, test } from "vitest";

import { comparisonVariants } from "./compare";
import { emptyDraft } from "./draft";
import type { Profile } from "./models";
import { jobBody } from "./request";

const profile: Profile = {
  audio: false,
  cloud: false,
  color: "",
  defaults: { n: 2 },
  frames: { end: false, start: false },
  group: "",
  id: "kroma",
  inpaint: false,
  kind: "image",
  name: "Kroma",
  references: 0,
  samplers: [],
  status: "",
  videoReferences: 0,
};

test("a chosen count of one is sent, not left to the model's default", () => {
  const draft = { ...emptyDraft("image"), prompt: "An apple" };
  const count = (settings: object) =>
    (jobBody({ ...draft, settings }, profile, new Map()).request as Record<string, unknown>).n;
  expect(count({ n: 1 })).toBe(1);
  expect(count({})).toBeUndefined();
});

test("each comparison variant makes one image", () => {
  const draft = {
    ...emptyDraft("image"),
    compare: {
      axis: "seed" as const,
      loras: [],
      mix: false,
      models: [],
      seeds: 2,
      sizes: [],
      without: false,
    },
    prompt: "An apple",
    settings: { n: 4 },
  };
  const variants = comparisonVariants(draft, profile, [profile], new Map());
  expect(variants.length).toBeGreaterThan(0);
  for (const variant of variants) expect(variant.settings?.n).toBe(1);
});
