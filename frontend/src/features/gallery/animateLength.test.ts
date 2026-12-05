import { expect, test } from "vitest";

import type { ComposerInput } from "../../../shared/generation-input";
import type { MediaItem } from "../../../shared/media";
import type { Profile } from "../../../shared/profiles";
import { lengthChoices } from "../generation/length.ts";
import { generationInput } from "../generation/payload.ts";
import { animationInput, retainedAnimationProfile } from "./animateLength.ts";

const input = {
  kind: "video",
  profileId: "",
  prompt: "A bird",
  fps: 24,
  frames: 81,
  steps: 8,
  referenceAssets: [],
  width: 1024,
  height: 1024,
} as unknown as ComposerInput;
const local = {
  id: "h3",
  kind: "video",
  label: "Motion Quality",
  model: "h3",
  workflow: "h3",
  family: "minimax-h3",
  ready: true,
  defaults: { frames: 192, fps: 24, steps: 8 },
  capabilities: { frames: true, fps: false },
  constraints: { frames: { min: 124, max: 362, step: 17, offset: 5 } },
  mediaInputs: [{ id: "first", role: "start" }],
} as Profile;
const cloud = {
  ...local,
  id: "cloud",
  provider: "cliproxyapi",
  defaults: { duration: 6, steps: 1 },
  capabilities: { duration: true, frames: false, fps: false },
  constraints: { duration: { min: 1, max: 15, step: 1 } },
} as Profile;

test("Length uses the selected profile's seconds or offset frame grid without changing steps", () => {
  expect(animationInput(input, cloud, 10).duration).toBe(10);
  const next = animationInput(input, local, 10);
  expect(next.frames).toBe(243);
  expect(next.fps).toBe(24);
  expect(next.steps).toBe(8);
  const choices = lengthChoices(next, local)!;
  expect(choices.value).toBe("243");
  expect(
    choices.data.some((option) => option.value === "243" && option.label === "10s"),
  ).toBeTruthy();
  expect(choices.data.every((option) => (Number(option.value) - 5) % 17 === 0)).toBeTruthy();
  expect(
    choices.data.every((option) => Number(option.value) >= 124 && Number(option.value) <= 362),
  ).toBeTruthy();
});

test("unsupported remembered lengths use the new profile's default and fixed controls stay disabled", () => {
  expect(animationInput(input, local, 3).frames).toBe(192);
  expect(animationInput(input, cloud, 30).duration).toBe(6);
  expect(animationInput(input, local, null).frames).toBe(192);
  for (const fixed of [
    { ...local, capabilities: { frames: false } },
    { ...local, constraints: { frames: { min: 192, max: 192 } } },
    { ...local, defaults: { ...local.defaults, fps: 0 } },
  ]) {
    expect(lengthChoices(animationInput(input, fixed, 10), fixed)).toBe(null);
    expect(animationInput(input, fixed, 10).frames).toBe(192);
  }
});

test("reference mode and the reference-capable backend own timing and limits", () => {
  const reference = { ...local, imageModes: { reference: { defaults: { fps: 30, frames: 243 } } } };
  expect(animationInput(input, reference, 8).frames).toBe(243);
  expect(animationInput(input, reference, 8).fps).toBe(30);
  const combined = {
    ...cloud,
    backend: "cloud",
    backendOptions: [
      { id: "cloud", label: "Cloud", references: 0, profile: cloud },
      { id: "local", label: "Local", references: 1, profile: local },
    ],
  };
  expect(animationInput(input, combined, 10).frames).toBe(243);
});

test("extending keeps its exact profile on Fast and Quality; Cloud and unavailable profiles resolve anew", () => {
  const item = {
    id: "clip",
    url: "sample.mp4",
    status: "done",
    type: "video",
    model: "other",
    settings: { profileId: local.id },
  } as MediaItem;
  const own = local;
  expect(retainedAnimationProfile([cloud, own], item, "local")).toBe(own);
  expect(retainedAnimationProfile([cloud, own], item)).toBe(own);
  expect(retainedAnimationProfile([cloud, own], item, "cloud")).toBeUndefined();
  expect(retainedAnimationProfile([{ ...own, ready: false }], item, "local")).toBeUndefined();
  expect(retainedAnimationProfile([own], { ...item, type: "image" }, "local")).toBeUndefined();
});

test("prepared review and queued input share timing, exact reference slots and source lineage", () => {
  const references = [
    { id: "source-frame", slot: "first", galleryItemId: "source", strength: 0.7 },
  ];
  for (const profile of [local, cloud]) {
    const prepared = animationInput(input, profile, 10);
    const writing = generationInput(prepared, profile, references as never);
    const queued = generationInput(
      { ...prepared, prompt: "Reviewed bird motion" },
      profile,
      references as never,
    );
    for (const key of [
      "duration",
      "frames",
      "fps",
      "steps",
      "profileId",
      "referenceAssets",
      "referenceDetails",
    ] as const)
      expect((queued as Record<string, unknown>)[key]).toStrictEqual(
        (writing as Record<string, unknown>)[key],
      );
    expect(queued.referenceAssets).toStrictEqual([
      { assetId: "source-frame", slot: "first", strength: 0.7 },
    ]);
    expect(queued.referenceDetails[0].galleryItemId).toBe("source");
  }
});
