import "../fixtures/sample-profiles.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { saveImportedWorkflow } from "./custom-workflows.ts";
import { sanitizeGenerateBody, validateReferenceSlots } from "./validation.ts";

const exact = {
  UNETLoader: {
    input: {
      required: {
        unet_name: [["real-dream-klein9b-1-fp8.safetensors"]],
        weight_dtype: [["default"]],
      },
    },
  },
  CLIPLoader: {
    input: { required: { clip_name: [["qwen_3_8b_fp8mixed.safetensors"]], type: [["flux2"]] } },
  },
  VAELoader: { input: { required: { vae_name: [["flux2-vae.safetensors"]] } } },
  UpscaleModelLoader: {
    input: { required: { model_name: ["COMBO", { options: ["4x-ClearRealityV1.pth"] }] } },
  },
  KSampler: {
    input: {
      required: {
        seed: ["INT", { min: 0, max: 999999 }],
        steps: ["INT", { min: 1, max: 100 }],
        cfg: ["FLOAT", { min: 0, max: 100, step: 0.1 }],
        sampler_name: [["euler"]],
        scheduler: [["simple"]],
        denoise: ["FLOAT", { min: 0, max: 1, step: 0.01 }],
      },
    },
  },
  "Image Resize (rgthree)": {
    input: {
      required: { width: ["INT", { min: 16, max: 4096 }], height: ["INT", { min: 16, max: 4096 }] },
    },
  },
  LoraLoader: {
    input: {
      required: {
        lora_name: [[] as string[]],
        strength_model: ["FLOAT", { min: -10, max: 10, step: 0.01 }],
      },
    },
  },
  LoadImage: {},
  ImageUpscaleWithModel: {},
  TextEncodeQwenImageEditPlus: {},
  VAEEncode: {},
  VAEDecode: {},
  ConditioningZeroOut: {},
  FluxGuidance: {},
  "Lora Loader Stack (rgthree)": {},
  SaveImage: {},
  CLIPTextEncode: {},
  EmptyLatentImage: {
    input: {
      required: { width: ["INT"], height: ["INT"], batch_size: ["INT", { min: 1, max: 8 }] },
    },
  },
};

const request = {
  kind: "image",
  workflow: "custom:flux2-real-dream-image-edit",
  profileId: "custom:flux2-real-dream-image-edit",
  model: "custom:flux2-real-dream-image-edit",
  prompt: "Remove the hat",
  width: 1216,
  height: 1536,
  steps: 2,
  cfg: 1,
  denoise: 1,
  sampler: "euler",
  scheduler: "simple",
  count: 1,
  textEncoder: "qwen_3_8b_fp8mixed.safetensors",
  vae: "flux2-vae.safetensors",
  clipType: "flux2",
  weightDtype: "default",
};

test("reference capacity comes from exact roles or the retained single start-image capability", () => {
  const references = Array.from({ length: 10 }, (_, index) => ({
    slot: `reference-${index}`,
    assetId: "same-owned-asset",
  }));
  const profile = { mediaInputs: references.map(({ slot }) => ({ id: slot, max: 1 })) };
  validateReferenceSlots(references, profile);
  assert.throws(
    () => validateReferenceSlots([...references, references[0]], profile),
    /at most 1 image/,
  );
  const img2img = { capabilities: { startImage: true } };
  const start = { slot: "image", assetId: "owned-asset" };
  validateReferenceSlots([start], img2img);
  assert.throws(() => validateReferenceSlots(references.slice(0, 2), img2img), /at most 1 image/);
});

test("image-edit validation enforces required reference slots and preserves explicit seeds", () => {
  assert.throws(() => sanitizeGenerateBody(request, exact, {}), /Reference image is required/);
  const input = {
    ...request,
    count: 4,
    referenceAssets: [{ slot: "reference", assetId: "upload-id" }],
  };
  const body = sanitizeGenerateBody(input, exact, {});
  assert.equal(body.referenceAssets[0].assetId, "upload-id");
  assert.equal(body.count, 1);
  assert.equal(body.seed, "");
  assert.deepEqual(body.promptPolicy, { policy: "preserve-source-v1", version: 1 });
  for (const seed of [0, "0"])
    assert.equal(sanitizeGenerateBody({ ...input, seed }, exact, {}).seed, "0");
});

test("omitted settings take the profile's defaults, not ComfyUI's node defaults", () => {
  const generic = structuredClone(exact);
  Object.assign(generic.KSampler.input.required, {
    steps: ["INT", { default: 20, min: 1, max: 100 }],
    cfg: ["FLOAT", { default: 8, min: 0, max: 100, step: 0.1 }],
  });
  const { steps, cfg, width, height, clipType, textEncoder, vae, ...rest } = request;
  const body = sanitizeGenerateBody(
    { ...rest, referenceAssets: [{ slot: "reference", assetId: "upload-id" }] },
    generic,
    {},
  );
  assert.deepEqual([body.steps, body.cfg, body.width, body.height], [2, 1, 1216, 1536]);
  assert.deepEqual([body.textEncoder, body.vae], [textEncoder, vae]);
  // No clip type of its own, so the graph takes the profile's (flux2), not a generic stand-in.
  assert.equal(body.clipType, "");
});

test("submission fills a missing negative from the guide and preserves the caller's text", () => {
  const raw = JSON.parse(
    fs.readFileSync(
      new URL("../../config/profiles/flux2-real-dream-image-edit.json", import.meta.url),
      "utf8",
    ),
  );
  raw.studio.id = "guided-negative";
  raw.studio.capabilities.cfg = true;
  raw.studio.capabilities.negativePrompt = true;
  saveImportedWorkflow(raw);
  const input = {
    ...request,
    workflow: "custom:guided-negative",
    profileId: "custom:guided-negative",
    model: "custom:guided-negative",
    referenceAssets: [{ slot: "reference", assetId: "upload-id" }],
    cfg: 3,
  };
  const prompting: NonNullable<Parameters<typeof sanitizeGenerateBody>[3]> = (profile) => {
    assert.equal((profile as typeof profile & { id: string }).id, input.profileId);
    return { negative: { effect: "recommended", default: "blur" } };
  };
  const run = (patch: { negative?: string; cfg?: number }) =>
    sanitizeGenerateBody({ ...input, ...patch }, exact, {}, prompting);
  assert.equal(run({}).negative, "blur");
  assert.equal(run({ negative: "" }).negative, "blur");
  assert.equal(run({ negative: "  keep my wording  " }).negative, "  keep my wording  ");
  assert.equal(run({ cfg: 1 }).negative, "");
});

test("an unavailable LoRA inventory refuses an enabled stack instead of dropping it", () => {
  const raw = JSON.parse(
    fs.readFileSync(
      new URL("../../config/profiles/flux2-real-dream-image-edit.json", import.meta.url),
      "utf8",
    ),
  );
  raw.studio.id = "stack-inventory";
  raw.studio.capabilities.lora = true;
  saveImportedWorkflow(raw);
  const input = {
    ...request,
    workflow: "custom:stack-inventory",
    model: "custom:stack-inventory",
    referenceAssets: [{ slot: "reference", assetId: "upload-id" }],
    loras: [{ name: "effect.safetensors", strength: 1 }],
  };
  assert.throws(() => sanitizeGenerateBody(input, exact), /no LoRA inventory/);
  const body = sanitizeGenerateBody(
    { ...input, loras: [{ ...input.loras[0], enabled: false }] },
    exact,
  );
  assert.deepEqual(body.loras, []);
});

test("generation refuses a stack over the model's limit and leaves zero-strength LoRAs off", () => {
  const raw = JSON.parse(
    fs.readFileSync(
      new URL("../../config/profiles/flux2-real-dream-image-edit.json", import.meta.url),
      "utf8",
    ),
  );
  raw.studio.id = "stack-limit";
  raw.studio.capabilities.lora = true;
  raw.studio.loraStack.max = 1;
  saveImportedWorkflow(raw);
  const worker = structuredClone(exact);
  const one = { name: "effect-one.safetensors", strength: 1 };
  const two = { name: "effect-two.safetensors", strength: 1 };
  worker.LoraLoader.input.required.lora_name = [[one.name, two.name]];
  const run = (loras: { name: string; strength: number; enabled?: boolean }[]) =>
    sanitizeGenerateBody(
      {
        ...request,
        workflow: "custom:stack-limit",
        model: "custom:stack-limit",
        referenceAssets: [{ slot: "reference", assetId: "upload-id" }],
        loras,
      },
      worker,
    );
  assert.throws(() => run([one, two]), /takes at most 1 enabled LoRAs/);
  assert.deepEqual(run([one, { ...two, strength: 0 }, { ...two, enabled: false }]).loras, [
    { ...one, enabled: true },
  ]);
});
