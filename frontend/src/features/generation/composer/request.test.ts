import { type Profile, ofKind } from "studio-web";
import type { StoreSettings } from "studio-web/types";
import { expect, test } from "vitest";

import { paramsOf } from "../../gallery/MediaDetailsRows";
import { runDraft } from "../openComposer";
import { comparisonVariants } from "./compare";
import { emptyDraft } from "./draft";
import { jobBody } from "./request";

const profile: Profile = {
  audio: false,
  cloud: false,
  color: "",
  defaults: { n: 2 },
  frames: { end: false, start: false },
  group: "",
  id: "kroma",
  edit: false,
  inpaint: false,
  kind: "image",
  name: "Kroma",
  negative: false,
  references: 0,
  samplers: [],
  status: "",
  unknown: false,
  videoReferences: 0,
};

test("a chosen count of one is sent, not left to the model's default", () => {
  const draft = { ...emptyDraft("image"), prompt: "An apple" };
  const count = (settings: object) => jobBody({ ...draft, settings }, profile).request.count;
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
  for (const variant of variants) expect(variant.settings?.count).toBe(1);
});

test("a run sends the typed prompt and each LoRA's chosen trigger words, which Recreate restores", () => {
  const draft = {
    ...emptyDraft("image"),
    loras: [
      { enabled: true, name: "film", strength: 0.8, triggers: true },
      { enabled: true, name: "ink", strength: 1, triggers: ["inked"] },
      { enabled: true, name: "rain", strength: 0.5, triggers: false },
    ],
    prompt: "An apple",
  };
  const { request } = jobBody(draft, profile);
  expect(request).toMatchObject({
    loras: [
      { name: "film", strength: 0.8 },
      { name: "ink", strength: 1, triggers: ["inked"] },
      { name: "rain", strength: 0.5, triggers: [] },
    ],
    prompt: "An apple",
  });
  const settings = request as StoreSettings;
  expect(runDraft("image", "kroma", "An apple", paramsOf({ settings })).loras).toEqual(draft.loras);
});

test("a negative prompt is sent only when guidance makes the model read it", () => {
  const draft = { ...emptyDraft("image"), prompt: "An apple" };
  const negative = (settings: object, reads = false) =>
    (
      jobBody(
        { ...draft, settings: { negative_prompt: "blurry", ...settings } },
        { ...profile, negative: reads },
      ).request as Record<string, unknown>
    ).negative;
  expect(negative({})).toBeUndefined();
  expect(negative({}, true)).toBe("blurry");
  expect(negative({ guidance_scale: 4 })).toBe("blurry");
  expect(negative({ guidance_scale: 1 }, true)).toBeUndefined();
});

test("a fixed-step model is sent neither steps nor quality", () => {
  const draft = {
    ...emptyDraft("image"),
    prompt: "An apple",
    settings: { num_inference_steps: 30, quality: "high" },
  };
  const request = (fixedSteps?: number) =>
    jobBody(draft, { ...profile, fixedSteps }).request as Record<string, unknown>;
  expect(request()).toMatchObject({ steps: 30, quality: "high" });
  expect(request(8)).not.toHaveProperty("steps");
  expect(request(8)).not.toHaveProperty("quality");
});

test("a cloud model is sent only a quality it offers", () => {
  const draft = { ...emptyDraft("image"), prompt: "An apple", settings: { quality: "high" } };
  const cloud = { ...profile, cloud: true, id: "grok-imagine-image-2.0" };
  const quality = (offered: Profile) =>
    (jobBody(draft, offered).request as { quality?: string }).quality;
  expect(quality(cloud)).toBeUndefined();
  expect(quality({ ...cloud, qualities: ["high"] })).toBe("high");
});

test("a model not yet known is offered for either output and runs as the one chosen", () => {
  const unknown: Profile = { ...profile, id: "fresh", kind: "unknown", unknown: true };
  const [video] = ofKind([profile, unknown], "video");
  expect(video?.id).toBe("fresh");
  expect(jobBody({ ...emptyDraft("video"), prompt: "A gum tree" }, video!).kind).toBe("video");
});

test("a transparent background is sent only to a model whose card says it makes one", () => {
  const draft = {
    ...emptyDraft("image"),
    prompt: "An apple",
    settings: { background: "transparent" as const },
  };
  const background = (transparent: boolean) =>
    (jobBody(draft, { ...profile, transparent }).request as Record<string, unknown>).background;
  expect(background(false)).toBeUndefined();
  expect(background(true)).toBe("transparent");
});
