import assert from "node:assert/strict";
import test from "node:test";

import { localFallbackInput, localFallbackProfile } from "../domain/cloud-fallback.ts";

const slot = (id: string, role: string) => ({ id, kind: "image", role });
const grok = { id: "grok-image", kind: "image", provider: "cliproxyapi" };
const flux = {
  id: "flux",
  kind: "image",
  model: "flux",
  workflow: "flux",
  defaults: { width: 1024, height: 1024, steps: 8 },
  constraints: {
    width: { min: 256, max: 2048, step: 16 },
    height: { min: 256, max: 2048, step: 16 },
  },
};
const qwenEdit = { ...flux, id: "qwen-edit", mediaInputs: [slot("image", "start")] };
const wan = {
  id: "wan",
  kind: "video",
  model: "wan",
  workflow: "wan",
  defaults: { width: 832, height: 480, fps: 16, frames: 81 },
  constraints: { frames: { min: 17, max: 121, step: 4 } },
  capabilities: { sound: false },
  mediaInputs: [slot("start", "start"), slot("end", "end")],
};

test("a refused cloud run picks Where Work Runs' local default, the edit model for references", () => {
  const profiles = [grok, flux, qwenEdit, { ...flux, id: "parked", availability: "parked" }];
  const defaults = { imageModel: "grok-image", editModel: "qwen-edit" };
  assert.equal(localFallbackProfile({ kind: "image" }, profiles, defaults)?.id, "flux");
  const edit = { kind: "image", referenceAssets: [{ assetId: "a", slot: "image" }] };
  assert.equal(localFallbackProfile(edit, profiles, defaults)?.id, "qwen-edit");
  // No local profile takes the references, or none is local: nothing to fall back to.
  assert.equal(localFallbackProfile(edit, [grok, flux], defaults), undefined);
  assert.equal(localFallbackProfile({ kind: "video" }, profiles, defaults), undefined);
});

test("the local run keeps the typed prompt and references, fitted to the local model", () => {
  const fallbackFrom = {
    provider: "cliproxyapi",
    model: "grok-imagine-video-1.5",
    profileId: "grok-video",
    reason: "x",
  };
  const input = localFallbackInput(
    {
      kind: "video",
      prompt: "A pier at dusk",
      refusedPrompt: "A storm hits the pier",
      profileId: "grok-video",
      model: "grok-imagine-video-1.5",
      resolution: "720p",
      width: 1280,
      height: 720,
      duration: 6,
      seed: "7",
      referenceAssets: [
        { assetId: "last", slot: "end" },
        { assetId: "first", slot: "image" },
      ],
    },
    wan,
    fallbackFrom,
  );
  assert.equal(input.prompt, "A storm hits the pier");
  assert.equal(input.refusedPrompt, undefined);
  assert.equal(input.resolution, undefined);
  assert.deepEqual([input.profileId, input.model, input.seed], ["wan", "wan", "7"]);
  assert.deepEqual(input.referenceAssets, [
    { assetId: "first", slot: "start" },
    { assetId: "last", slot: "end" },
  ]);
  // 16:9 within the model's own pixel budget, and 6 s on its frame grid at 16 fps.
  assert.ok(typeof input.width === "number");
  assert.ok(typeof input.height === "number");
  assert.ok(input.width * input.height <= 832 * 480 * 1.05);
  assert.equal(Math.round((input.width / input.height) * 9), 16);
  assert.equal(input.frames, 97);
  assert.equal(input.fallbackFrom, fallbackFrom);
});
