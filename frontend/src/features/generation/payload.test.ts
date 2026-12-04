import assert from "node:assert/strict";
import test from "node:test";

import type { ComposerInput } from "../../../../shared/generation-input.ts";
import { type Profile, profileOnBackend } from "../../../../shared/profiles.ts";
import { generationInput } from "./payload.ts";

test("A generation omits incompatible LoRAs without changing the staged stack", () => {
  const compatible: Profile = {
    id: "image:ink",
    label: "Ink",
    kind: "image",
    family: "ink",
    model: "ink.safetensors",
    workflow: "ink",
    capabilities: { lora: true },
    defaults: { width: 1024, height: 1024 },
    options: { loras: ["detail.safetensors", "wash.safetensors"] },
  };
  const other = {
    ...compatible,
    id: "image:wash",
    family: "wash",
  };
  const draft: ComposerInput = {
    kind: "image",
    profileId: compatible.id,
    width: 1024,
    height: 1024,
    prompt: "A copper bird",
    negative: "",
    steps: 12,
    cfg: 4,
    seed: "",
    count: 1,
    denoise: 0.65,
    fps: 24,
    frames: 81,
    loras: [
      { name: "detail.safetensors", strength: 0.65, enabled: true, triggers: ["ink"] },
      { name: "wash.safetensors", strength: 0.8, enabled: false },
    ],
    referenceAssets: [],
  };
  const metadata = {
    "detail.safetensors": { families: ["ink"] },
    "wash.safetensors": { families: ["ink", "wash"] },
  };
  const staged = structuredClone(draft);
  assert.deepEqual(generationInput(draft, other, [], metadata).loras, [draft.loras[1]]);
  assert.deepEqual(generationInput(draft, compatible, [], metadata).loras, staged.loras);
  assert.deepEqual(draft, staged);
});

test("A backend projection uses only its own recipe and image modes", () => {
  const comfyui: Profile = {
    id: "image:ink",
    label: "Ink",
    kind: "image",
    family: "ink",
    model: "ink.safetensors",
    workflow: "ink",
    backend: "comfyui",
    capabilities: {},
    defaults: {},
  };
  const combined: Profile = {
    ...comfyui,
    backend: "radiance",
    backendOptions: [
      { id: "comfyui", label: "ComfyUI", ready: true, references: 0, profile: comfyui },
    ],
    recipe: { label: "Previous backend" },
    editReferences: true,
    keepsCharacters: true,
    imageModes: { reference: { defaults: { cfg: 4 } } },
  };
  const selected = profileOnBackend(combined, "comfyui");
  assert.equal(selected?.backend, "comfyui");
  assert.equal(selected.recipe, undefined);
  assert.equal(selected.editReferences, undefined);
  assert.equal(selected.keepsCharacters, undefined);
  assert.equal(selected.imageModes, undefined);
});
