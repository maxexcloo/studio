import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { Graph } from "../domain/workflow-modes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-run-upscale-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const { modelFiles } = await import("./weights.ts");
const { dropsAutoUpscale, pairRunOutputs, planRunUpscale } = await import("./combined-run.ts");
const { nextProgress } = await import("../domain/progress-phase.ts");
const { RunTimer } = await import("../domain/generation-timing.ts");

const combo = (values: string[]) => ["COMBO", { options: values }];
const info = {
  SeedVR2LoadDiTModel: {
    input: {
      required: { model: combo(["seedvr2_ema_7b_fp16.safetensors"]), device: combo(["cuda:0"]) },
      optional: { offload_device: combo(["none", "cpu"]) },
    },
  },
  SeedVR2LoadVAEModel: {
    input: {
      required: { model: combo(["ema_vae_fp16.safetensors"]), device: combo(["cuda:0"]) },
      optional: { offload_device: combo(["none", "cpu"]) },
    },
  },
  SeedVR2VideoUpscaler: {
    input: { required: {}, optional: { offload_device: combo(["none", "cpu"]) } },
  },
};
for (const file of ["seedvr2_ema_7b_fp16.safetensors", "ema_vae_fp16.safetensors"] as const) {
  const handle = fs.openSync(path.join(dir, file), "w");
  fs.ftruncateSync(handle, modelFiles[file].bytes);
  fs.closeSync(handle);
}

const runGraph = (): Graph => ({
  1: { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 768, batch_size: 2 } },
  8: { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 0] } },
  9: { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "studio/image" } },
});
const body: Parameters<typeof planRunUpscale>[1] = {
  prompt: "a lighthouse",
  seed: "42",
  width: 1024,
  height: 768,
  model: "flux.safetensors",
  autoUpscale: { quality: "high", faceDetail: false },
};

test("Smart upscale goes into the run's own graph, fed by the picture the run saves", () => {
  const planned = planRunUpscale(runGraph(), body, info);
  assert.equal(planned.skipped, undefined);
  assert.deepEqual(planned.pairs, [{ base: "9", upscale: "studio_up0_9" }]);
  assert.ok("graph" in planned);
  const { graph } = planned;
  // The run's own save stays, so a stopped upscale still leaves the picture.
  assert.equal(graph["9"].class_type, "SaveImage");
  assert.deepEqual(graph.studio_up0_2.inputs.image, ["8", 0]);
  assert.deepEqual(graph.studio_up0_5.inputs.image, ["studio_up0_2", 0]);
  assert.equal(
    graph.studio_up0_5.inputs.color_correction,
    "wavelet",
    "automatic upscale uses the same colour correction as manual upscale",
  );
  assert.deepEqual(graph.studio_up0_9.inputs.images, ["studio_up0_5", 0]);
  assert.equal(graph.studio_up0_1, undefined, "no LoadImage: nothing is staged");
  assert.equal(
    (graph.studio_up0_5 as Graph[string] & { _meta: { studioPhase: string } })._meta.studioPhase,
    "Upscaling to 4K",
  );
});

test("a run whose upscale can't be set up goes ahead and says why", () => {
  const planned = planRunUpscale(runGraph(), body, {});
  assert.match(planned.skipped!, /SeedVR2 nodes/);
  const noSave = planRunUpscale(
    { 1: { class_type: "PreviewImage", inputs: { images: ["8", 0] } } },
    body,
    info,
  );
  assert.match(noSave.skipped!, /saves no image/);
});

test("each saved picture carries its own upscale; upscales are not pictures of their own", () => {
  const image = (filename: string) => ({
    images: [{ filename, subfolder: "studio", type: "output" }],
  });
  const pairs = [{ base: "9", upscale: "studio_up0_9" }];
  const done = pairRunOutputs(
    "primary",
    {
      1: { images: [{ filename: "reference.png", type: "input" }] },
      9: { images: [image("a.png").images[0], image("b.png").images[0]] },
      studio_up0_9: { images: [image("a-up.png").images[0], image("b-up.png").images[0]] },
    },
    pairs,
  );
  assert.deepEqual(
    done.map((result) => [result.output.filename, result.upscale?.filename]),
    [
      ["a.png", "a-up.png"],
      ["b.png", "b-up.png"],
    ],
  );
  // Stopped mid-upscale: the picture is there, its upscale is not.
  const stopped = pairRunOutputs("primary", { 9: image("a.png") }, pairs);
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].paired, true);
  assert.equal(stopped[0].upscale, null);
});

test("embedded upscales share one set of SeedVR2 loaders", () => {
  const run = runGraph();
  run["10"] = run["9"];
  const planned = planRunUpscale(run, body, info);
  assert.ok("graph" in planned);
  const { graph } = planned;
  for (const input of ["dit", "vae"]) {
    const link = graph.studio_up0_5.inputs[input] as [string, number];
    assert.deepEqual(graph.studio_up1_5.inputs[input], link);
    assert.equal(graph[link[0]].inputs.cache_model, false);
  }
});

test("the upscale reads as part of the run, and its time is not the model's", () => {
  const planned = planRunUpscale(runGraph(), body, info);
  assert.ok("graph" in planned);
  const { graph } = planned;
  const progress = nextProgress(graph, {
    type: "progress",
    data: { node: "studio_up0_5", value: 3, max: 10 },
  });
  assert.ok(progress);
  assert.equal(progress.phase, "Upscaling to 4K");
  assert.equal(progress.steps, false);
  const timer = new RunTimer(graph, { endNodes: ["9"] });
  timer.note({ type: "execution_start", data: {} }, 1000);
  const executed = { type: "executed", data: { node: "9", output: {} } };
  timer.note(executed, 5000);
  timer.note({ type: "execution_success", data: {} }, 60_000);
  assert.equal(timer.result()!.runMs, 4000);
});

test("a 2K/4K pick drops once a reference or a painted mask decides the size", () => {
  // Plain image mode: a 2K/4K pick on a model with no reference goes through.
  assert.equal(
    dropsAutoUpscale({ inpaint: null, referencesFamily: 0, hasReference: false }),
    false,
  );
  // A reference-image model (Flux.2, Klein, Qwen-Image 2.1): once a reference
  // is actually staged, the pick that was fine moments ago has to drop.
  assert.equal(dropsAutoUpscale({ inpaint: null, referencesFamily: 1, hasReference: true }), true);
  // Same model, no reference staged yet: nothing to drop it for.
  assert.equal(
    dropsAutoUpscale({ inpaint: null, referencesFamily: 1, hasReference: false }),
    false,
  );
  // A painted mask, on any family: the result is the original picture's size.
  assert.equal(
    dropsAutoUpscale({ inpaint: { box: {} }, referencesFamily: 0, hasReference: false }),
    true,
  );
  // A plain img2img start image (no references slot): still the model's own pick to make.
  assert.equal(dropsAutoUpscale({ inpaint: null, referencesFamily: 0, hasReference: true }), false);
  // A reference that only guides (Ref): the picked size is the output's, so its 2K/4K stays.
  assert.equal(
    dropsAutoUpscale({
      inpaint: null,
      referencesFamily: 1,
      hasReference: true,
      referenceRole: "reference",
    }),
    false,
  );
  assert.equal(
    dropsAutoUpscale({
      inpaint: { box: {} },
      referencesFamily: 1,
      hasReference: true,
      referenceRole: "reference",
    }),
    true,
  );
});
