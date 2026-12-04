import "../fixtures/sample-profiles.ts";
import "../fixtures/local-worker.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import type { Graph } from "../domain/workflow-modes.ts";
import { userWorkflowsDir } from "./custom-workflows.ts";
import {
  composeWorkflowPrompt,
  customWorkflowGraph,
  nameSavesForRun,
  saveIntoStudioFolder,
} from "./graphs.ts";

test("workflow prompt policy remains separate from the user edit", () => {
  const composed = composeWorkflowPrompt(
    {
      promptComposition: {
        prefix: "Edit: ",
        suffix: "Keep everything else the same.",
        policy: "preserve-v1",
        version: 1,
      },
    } as Parameters<typeof composeWorkflowPrompt>[0],
    "Remove the hat",
  );
  assert.equal(composed, "Edit: Remove the hat\n\nKeep everything else the same.");
});

test("bundled Flux edit graph binds its reference, prompt policy, and rgthree LoRAs", async () => {
  const graph = await customWorkflowGraph({
    workflow: "custom:flux2-real-dream-image-edit",
    prompt: "Remove the hat",
    width: 1216,
    height: 1536,
    steps: 2,
    cfg: 1,
    denoise: 1,
    sampler: "euler",
    scheduler: "simple",
    seed: 42,
    referenceAssets: [
      { slot: "reference", assetId: "asset-1", comfyName: "staged-reference.png" } as NonNullable<
        Parameters<typeof customWorkflowGraph>[0]["referenceAssets"]
      >[number],
    ],
    loras: [{ name: "style.safetensors", enabled: true, strength: 0.7 }],
  });
  assert.equal(graph["369"].inputs.image, "staged-reference.png");
  assert.match(
    graph["372"].inputs.prompt as string,
    /^Edit: Remove the hat\n\nKeep the rest of the image exactly the same:/,
  );
  assert.equal(graph["374"].inputs.lora_01, "style.safetensors");
  assert.equal(graph["374"].inputs.strength_01, 0.7);
  assert.equal(graph["374"].inputs.lora_02, "None");
});

test("a single-user run from an imported workflow saves where the workflow says; saveIntoStudioFolder moves it", async () => {
  const request = {
    workflow: "custom:flux2-real-dream-image-edit",
    prompt: "Remove the hat",
    width: 1024,
    height: 1024,
    steps: 2,
    cfg: 1,
    seed: 42,
  };
  assert.equal((await customWorkflowGraph(request))["375"].inputs.filename_prefix, "Flux2_dev");

  const graph = saveIntoStudioFolder({
    1: {
      class_type: "SaveImage",
      inputs: { filename_prefix: "%date:yyyy-MM-dd%/renders/portrait" },
    },
    2: { class_type: "VHS_VideoCombine", inputs: { filename_prefix: ["9", 0] } },
    3: { class_type: "SaveAnimatedWEBP", inputs: { filename_prefix: "../../elsewhere/" } },
    4: { class_type: "KSampler", inputs: { seed: 1 } },
  });
  assert.equal(graph[1].inputs.filename_prefix, "studio/portrait");
  assert.equal(
    graph[2].inputs.filename_prefix,
    "studio/output",
    "a prefix fed by another node becomes a plain one",
  );
  assert.equal(graph[3].inputs.filename_prefix, "studio/elsewhere");
  assert.equal("filename_prefix" in graph[4].inputs, false);
});

test("account image runs and their upscales save into the owner's folder", async () => {
  const { accountOutputSubfolder } = await import("../account/account-ownership.ts");
  const graph = saveIntoStudioFolder(
    {
      1: { class_type: "SaveImage", inputs: { filename_prefix: "studio/upscale" } },
      2: { class_type: "SaveImage", inputs: { filename_prefix: "image" } },
    },
    "account-a",
  );
  assert.equal(graph[1].inputs.filename_prefix, `${accountOutputSubfolder("account-a")}/upscale`);
  assert.equal(graph[2].inputs.filename_prefix, `${accountOutputSubfolder("account-a")}/image`);
});

test("a profile's graph inpaints the crop at its working size, stitches it back and can decode in tiles", async () => {
  const graph = await customWorkflowGraph({
    workflow: "custom:flux2-real-dream-image-edit",
    prompt: "Remove the hat",
    width: 1216,
    height: 1536,
    denoise: 1,
    seed: 42,
    referenceAssets: [
      { slot: "reference", assetId: "asset-1", comfyName: "original.png" } as NonNullable<
        Parameters<typeof customWorkflowGraph>[0]["referenceAssets"]
      >[number],
    ],
    inpaint: {
      original: "original.png",
      crop: "crop.png",
      mask: "mask.png",
      composite: "stitch.png",
      box: { x: 96, y: 160, width: 512, height: 640 },
      work: { width: 912, height: 1136 },
      strength: 0.8,
    },
    tiledDecode: true,
  });
  const linked = (value: unknown) => {
    assert.ok(Array.isArray(value));
    return graph[value[0]];
  };
  assert.equal(graph["369"].inputs.image, "crop.png");
  assert.deepEqual([graph["366"].inputs.width, graph["366"].inputs.height], [912, 1136]);
  const masked = linked(graph["373"].inputs.latent_image);
  assert.equal(masked.class_type, "SetLatentNoiseMask");
  assert.equal(linked(masked.inputs.mask).inputs.image, "mask.png");
  assert.equal(graph["373"].inputs.denoise, 0.8);
  const stitch = linked(graph["375"].inputs.images);
  assert.equal(stitch.class_type, "ImageCompositeMasked");
  assert.deepEqual([stitch.inputs.x, stitch.inputs.y], [96, 160]);
  assert.equal(linked(stitch.inputs.destination).inputs.image, "original.png");
  assert.equal(linked(stitch.inputs.mask).inputs.image, "stitch.png");
  assert.equal(linked(linked(stitch.inputs.source).inputs.image).class_type, "VAEDecodeTiled");
});

test("a request without CFG (a distilled profile) keeps the graph's own CFG", async () => {
  const request = {
    workflow: "custom:flux2-real-dream-image-edit",
    prompt: "Remove the hat",
    width: 1024,
    height: 1024,
    steps: 2,
    seed: 42,
  };
  const cfgOf = (graph: Graph) =>
    Object.values(graph).find((node) => typeof node.inputs?.cfg === "number")?.inputs.cfg;
  const own = cfgOf(await customWorkflowGraph(request));
  assert.ok(typeof own === "number" && own > 0, "the graph keeps a usable CFG");
  assert.equal(cfgOf(await customWorkflowGraph({ ...request, cfg: own + 1 })), own + 1);
});

test("a request without steps (a fixed-step profile) keeps the graph's own steps", async () => {
  const request = {
    workflow: "custom:flux2-real-dream-image-edit",
    prompt: "Remove the hat",
    width: 1024,
    height: 1024,
    cfg: 1,
    seed: 42,
  };
  assert.equal((await customWorkflowGraph(request))["373"].inputs.steps, 2);
  assert.equal((await customWorkflowGraph({ ...request, steps: 6 }))["373"].inputs.steps, 6);
});

test("a guiding reference's strength reaches its mapped input; without one the graph keeps its own", async () => {
  fs.writeFileSync(
    path.join(userWorkflowsDir, "style-guided.json"),
    JSON.stringify({
      studio: {
        id: "style-guided",
        kind: "image",
        controls: { prompt: { node: "4", input: "text" } },
        mediaInputs: [
          {
            id: "style",
            role: "style",
            control: { node: "1", input: "image" },
            strength: { node: "3", input: "strength" },
          },
        ],
      },
      1: { class_type: "LoadImage", inputs: { image: "example.png" } },
      2: { class_type: "CLIPVisionEncode", inputs: { image: ["1", 0] } },
      3: { class_type: "StyleModelApply", inputs: { clip_vision_output: ["2", 0], strength: 0.6 } },
      4: { class_type: "CLIPTextEncode", inputs: { text: "" } },
    }),
  );
  const request = {
    workflow: "custom:style-guided",
    prompt: "A lighthouse",
    width: 1024,
    height: 1024,
    seed: 42,
    referenceAssets: [{ slot: "style", assetId: "asset-1", comfyName: "staged.png" }],
  };
  assert.equal((await customWorkflowGraph(request))["3"].inputs.strength, 0.6);
  const graph = await customWorkflowGraph({
    ...request,
    referenceAssets: [{ ...request.referenceAssets[0], strength: 1.25 }],
  });
  assert.equal(graph["1"].inputs.image, "staged.png");
  assert.equal(graph["3"].inputs.strength, 1.25);
});

test("MOSS edit conditioning keeps the staged and configured references in order", async () => {
  const references = ["first", "second", "third", "configured"];
  const images = Object.fromEntries(
    references.map((_, index) => [`images.image_${index}`, [`scale-${index}`, 0]]),
  );
  const graph: Graph = {
    positive: { class_type: "TextEncodeMOSSImageEdit", inputs: { text: "", ...images } },
    negative: { class_type: "TextEncodeMOSSImageEdit", inputs: { text: "", ...images } },
  };
  for (const [index, slot] of references.entries()) {
    graph[slot] = {
      class_type: "LoadImage",
      inputs: { image: slot === "configured" ? "saved.png" : "reference.png" },
    };
    graph[`scale-${index}`] = {
      class_type: "ImageScaleToTotalPixels",
      inputs: { image: [slot, 0] },
    };
  }
  fs.writeFileSync(
    path.join(userWorkflowsDir, "moss-optional-references.json"),
    JSON.stringify({
      studio: {
        id: "moss-optional-references",
        kind: "image",
        family: "moss_image",
        controls: {
          prompt: { node: "positive", input: "text" },
          negative: { node: "negative", input: "text" },
        },
        mediaInputs: references
          .filter((id) => id !== "configured")
          .map((id, index) => ({
            id,
            required: index === 0,
            control: { node: id, input: "image" },
          })),
      },
      graph,
    }),
  );
  const result = await customWorkflowGraph({
    workflow: "custom:moss-optional-references",
    prompt: "Change the red circle to blue",
    referenceAssets: [
      { slot: "second", comfyName: "second.png" },
      { slot: "first", comfyName: "first.png" },
    ],
  });
  for (const id of ["positive", "negative"]) {
    assert.deepEqual(
      Object.entries(result[id].inputs).filter(([key]) => key.startsWith("images.")),
      [
        ["images.image_0", ["scale-0", 0]],
        ["images.image_1", ["scale-1", 0]],
        ["images.image_2", ["scale-3", 0]],
      ],
    );
  }
  assert.equal(result.first.inputs.image, "first.png");
  assert.equal(result.second.inputs.image, "second.png");
  assert.equal(result.third, undefined);
  assert.equal(result.configured.inputs.image, "saved.png");
});

test("each run names its saves, so ComfyUI reruns them for an exact repeat", () => {
  const graph = () => ({
    1: { class_type: "SaveImage", inputs: { filename_prefix: "studio/image" } },
    2: { class_type: "VHS_VideoCombine", inputs: { filename_prefix: ["9", 0] } },
  });
  const first = nameSavesForRun(graph(), "893c2b7b-0000-4000-8000-000000000000");
  const repeat = nameSavesForRun(graph(), "a0a95ab6-0000-4000-8000-000000000000");
  assert.equal(first["1"].inputs.filename_prefix, "studio/image-893c2b7b");
  assert.equal(repeat["1"].inputs.filename_prefix, "studio/image-a0a95ab6");
  assert.deepEqual(first["2"].inputs.filename_prefix, ["9", 0]);
});
