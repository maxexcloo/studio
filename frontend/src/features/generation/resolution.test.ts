import { expect, test } from "vitest";

import type { ComposerInput } from "../../../shared/generation-input";
import type { Profile } from "../../../shared/profiles";
import {
  availableResolutions,
  profileStartingSize,
  resolutionApplies,
  selectedResolution,
  withResolution,
} from "../../../shared/resolution.ts";
import { generationInput } from "./payload.ts";

const profile = {
  kind: "image",
  native: { "2k": "yes", "4k": "maybe" } as const,
  constraints: {
    width: { min: 64, max: 4096, step: 32 },
    height: { min: 64, max: 4096, step: 32 },
  },
};
const input = { kind: "image", width: 1536, height: 864 };

test("only confirmed native tiers within the profile's limits are available", () => {
  expect(availableResolutions(profile, input)).toStrictEqual(["1K", "2K"]);
  expect(availableResolutions({ ...profile, native: {} }, input)).toStrictEqual(["1K"]);
  const four = { ...profile, native: { "2k": "yes", "4k": "yes" } };
  expect(availableResolutions(four, input)).toStrictEqual(["1K", "2K", "4K"]);
  const limited = {
    ...four,
    constraints: { ...four.constraints, width: { min: 64, max: 2304, step: 32 } },
  };
  expect(availableResolutions(limited, input)).toStrictEqual(["1K", "2K"]);
  expect(availableResolutions(limited, { width: 864, height: 1536 })).toStrictEqual([
    "1K",
    "2K",
    "4K",
  ]);
  expect(selectedResolution({ ...input, resolutionTier: "4K" }, profile)).toBeUndefined();
});

test("native tiers set actual dimensions without adding or replacing explicit upscale settings", () => {
  const sized = withResolution({ ...input, resolutionTier: "2K" }, profile);
  expect([sized.width, sized.height]).toStrictEqual([2048, 1152]);
  expect("autoUpscale" in sized).toBe(false);
  expect("tiledDecode" in sized && sized.tiledDecode).toBe(true);
  const autoUpscale = { quality: "high", target: 4096 };
  const explicit = withResolution({ ...input, resolutionTier: "2K", autoUpscale }, profile);
  expect(explicit.autoUpscale).toBe(autoUpscale);
  expect(withResolution(sized, profile)).toStrictEqual(sized);
  expect(() => withResolution({ ...input, resolutionTier: "4K" }, profile)).toThrow(
    /native resolution.*1K, 2K/,
  );
  const four = withResolution(
    { ...input, resolutionTier: "4K" },
    { ...profile, native: { "4k": "yes" } },
  );
  expect([four.width, four.height]).toStrictEqual([4096, 2304]);
  expect("autoUpscale" in four).toBe(false);
});

test("pixel sizes, references, masks, videos and provider resolutions keep their own sizing", () => {
  const explicit = { ...input, width: 2048, height: 1152 };
  expect(withResolution(explicit, profile)).toBe(explicit);
  for (const run of [
    { ...input, inpaint: { mask: "painted" } },
    { ...input, kind: "video" },
    { ...input, referenceAssets: [{ assetId: "own-asset" }] },
  ]) {
    const framed = { ...profile, aspectPolicy: "reference" };
    expect(resolutionApplies(run, framed)).toBe(false);
    expect(availableResolutions(framed, run)).toStrictEqual([]);
    expect(withResolution(run, framed)).toBe(run);
  }
  const provider = { ...profile, options: { resolutions: ["1k", "2k"] } };
  expect(resolutionApplies(input, provider)).toBe(false);
  expect(availableResolutions(provider)).toStrictEqual([]);
  expect(availableResolutions({ ...profile, constraints: {} })).toStrictEqual([]);
  expect(
    resolutionApplies(
      { ...input, referenceAssets: [{}], referenceRole: "reference" },
      {
        ...profile,
        aspectPolicy: "reference",
      },
    ),
  ).toBe(true);
});

const listedProfile: Profile = {
  ...profile,
  id: "image-model",
  label: "Image Model",
  kind: "image",
  model: "model",
  workflow: "workflow",
  family: "image",
  defaults: { width: 2048, height: 2048 },
  capabilities: {},
};

test("new image drafts select a supported preset for their profile", () => {
  const portrait: Profile = {
    ...listedProfile,
    defaults: { width: 864, height: 1152 },
    aspectPresets: [
      { label: "Square", w: 992, h: 992 },
      { label: "3:4", w: 864, h: 1152 },
    ],
  };
  const configured = profileStartingSize(portrait);
  expect(configured).toStrictEqual({ width: 864, height: 1152, resolutionTier: "1K" });
  // The profile's own tier keeps its presets' sizes; another tier scales them to its edge.
  expect(withResolution({ kind: "image", ...configured }, portrait)).toStrictEqual({
    kind: "image",
    width: 864,
    height: 1152,
    resolutionTier: "1K",
  });
  const larger = withResolution(
    { kind: "image", ...configured, resolutionTier: "2K" },
    {
      ...portrait,
      native: { "2k": "yes" },
    },
  );
  expect([larger.width, larger.height]).toStrictEqual([1536, 2048]);
  const native = profileStartingSize({ ...portrait, options: { resolutions: ["1k", "2k"] } });
  expect(native).toStrictEqual({ width: 864, height: 1152, resolution: "1k" });
  expect(profileStartingSize({ ...portrait, kind: "video" })).toStrictEqual({
    width: 864,
    height: 1152,
  });
  const landscape = {
    ...portrait,
    defaults: { width: 1152, height: 864 },
    aspectDefault: "4:3",
    aspectPresets: [
      ...portrait.aspectPresets!,
      { label: "4:3", w: 1152, h: 864 },
      { label: "9:16", w: 768, h: 1376 },
    ],
  };
  expect(profileStartingSize(landscape)).toStrictEqual(configured);
  expect(
    profileStartingSize({ ...landscape, kind: "video", options: { resolutions: ["480p"] } }),
  ).toStrictEqual({ width: 768, height: 1376 });
  expect(profileStartingSize({ ...landscape, aspectPolicy: "fixed" })).toStrictEqual({
    width: 1152,
    height: 864,
  });
  const flexible = profileStartingSize({ ...landscape, aspectPresets: [] });
  expect(flexible.width < flexible.height).toBeTruthy();
});

const draft: ComposerInput = {
  ...input,
  kind: "image",
  profileId: listedProfile.id,
  prompt: "A landscape",
  negative: "",
  steps: 20,
  cfg: 5,
  seed: "",
  count: 1,
  denoise: 0.65,
  fps: 24,
  frames: 81,
  loras: [],
  referenceAssets: [],
};

test("generation payload preserves tierless configured defaults and exact draft pixels", () => {
  for (const size of [2048, 3104]) {
    const configured = { ...listedProfile, defaults: { width: size, height: size } };
    const result = generationInput({ ...draft, ...configured.defaults }, configured, []);
    expect([result.width, result.height]).toStrictEqual([size, size]);
    expect(result.resolutionTier).toBeUndefined();
    expect("autoUpscale" in result).toBe(false);
  }
  const result = generationInput(draft, listedProfile, []);
  expect([result.width, result.height]).toStrictEqual([1536, 864]);
  expect(selectedResolution(draft, listedProfile)).toBeUndefined();
});

test("generation payload applies supported explicit tiers and clears unsupported remembered tiers", () => {
  for (const [tier, size] of [
    ["1K", [1024, 576]],
    ["2K", [2048, 1152]],
  ] as const) {
    const result = generationInput({ ...draft, resolutionTier: tier }, listedProfile, []);
    expect([result.width, result.height]).toStrictEqual(size);
    expect(result.resolutionTier).toBe(tier);
    expect("autoUpscale" in result).toBe(false);
  }
  const result = generationInput({ ...draft, resolutionTier: "4K" }, listedProfile, []);
  expect([result.width, result.height]).toStrictEqual([draft.width, draft.height]);
  expect(result.resolutionTier).toBeUndefined();
});

test("generation payload retains provider enum sizing despite a remembered pixel tier", () => {
  const provider = {
    ...listedProfile,
    options: { resolutions: ["1k", "2k"] },
    defaults: { resolution: "2k", width: 2048, height: 2048 },
  };
  const result: ComposerInput = generationInput(
    { ...draft, ...provider.defaults, resolutionTier: "1K" },
    provider,
    [],
  );
  expect(result.resolution).toBe("2k");
  expect([result.width, result.height]).toStrictEqual([2048, 2048]);
  expect(result.resolutionTier).toBeUndefined();
});
