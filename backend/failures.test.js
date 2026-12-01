import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { describeFailure, failureTitles } from "./failures.js";

test("configuration documents every generation failure headline", () => {
  const doc = fs.readFileSync(new URL("../CONFIGURATION.md", import.meta.url), "utf8");
  const headings = doc
    .split("\n")
    .filter((line) => line.startsWith("#"))
    .map((line) => line.replace(/^#+\s*/, ""));
  for (const title of failureTitles)
    assert.ok(headings.includes(title), `CONFIGURATION.md has no "#### ${title}"`);
});

test("a damaged safetensors file gets a plain title and hint, with the raw text kept", () => {
  const failure = describeFailure({
    message:
      "Error while deserializing header: header is too large. File path: D:\\ComfyUI\\models\\vae\\x.safetensors",
    nodeType: "VAELoader",
    nodeId: "8",
  });
  assert.equal(failure.title, "The VAE file is damaged");
  assert.equal(failure.file, "x.safetensors");
  assert.match(failure.summary, /^x\.safetensors couldn't be read/);
  assert.match(failure.hint, /download it again/);
  assert.equal(failure.nodeType, "VAELoader");
  assert.match(failure.detail, /x\.safetensors/);
});

test("the traceback keeps its last lines and unknown errors stay generic", () => {
  const failure = describeFailure({
    message: "RuntimeError: something odd\nmore",
    traceback: Array.from({ length: 60 }, (_, i) => `line ${i}\n`),
  });
  assert.equal(failure.title, "Generation failed");
  assert.equal(failure.summary, "something odd");
  assert.equal(failure.traceback.split("\n").length, 40);
  assert.match(failure.traceback, /line 59$/);
});

test("a run with no saved image becomes a visible failure", () => {
  const failure = describeFailure({
    message: "ComfyUI finished the run but saved no image.",
    noOutput: true,
  });
  assert.equal(failure.title, "No image was saved");
  assert.match(failure.hint, /Save Image/);
});

test("each fixable failure names its one-click fix", () => {
  assert.equal(
    describeFailure({
      message: "torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2 GiB",
    }).fix,
    "memory",
  );
  assert.equal(
    describeFailure({
      message: "Error while deserializing header: invalid header",
      nodeType: "VAELoader",
    }).fix,
    "redownload",
  );
  assert.equal(
    describeFailure({ message: "Prompt outputs failed validation: Value not in list: ckpt_name" })
      .fix,
    "rescan",
  );
  assert.equal(
    describeFailure({ message: "ComfyUI no longer has this run. It may have restarted." }).title,
    "ComfyUI dropped this run",
  );
  assert.equal(
    describeFailure({ message: "The operation was aborted due to timeout" }).title,
    "Lost the connection to ComfyUI",
  );
});

test("an unrelated memory message is not called out of memory", () => {
  assert.notEqual(
    describeFailure({ message: "CUDA error: an illegal memory access was encountered" }).fix,
    "memory",
  );
});

test("a missing node names its class from ComfyUI's validation answer", () => {
  const raw = `Comfy 400: {"error": {"type": "missing_node_type", "message": "Node 'Face fix' not found. The custom node may not be installed.", "extra_info": {"node_id": "4", "class_type": "FaceDetailer", "node_title": "Face fix"}}, "node_errors": {}}`;
  const failure = describeFailure({ message: raw });
  assert.equal(failure.fix, "node");
  assert.equal(failure.missingNode, "FaceDetailer");
});

test("the plain summary leads while ComfyUI's own words stay in the detail", () => {
  const failure = describeFailure({
    message: "ModuleNotFoundError: No module named 'sageattention'",
    friendly:
      "ComfyUI failed inside Python. Check that the selected model, custom nodes, and PyTorch version are compatible.",
  });
  assert.match(failure.summary, /^ComfyUI failed inside Python/);
  assert.match(failure.detail, /sageattention/);
});

test("a damaged file from a node that is not a loader keeps the general title", () => {
  const failure = describeFailure({
    message:
      "safetensors_rust.SafetensorError: Error while deserializing header: header is too large",
    nodeType: "KSampler",
  });
  assert.equal(failure.title, "A model file is damaged or incomplete");
  assert.match(failure.summary, /^A model file couldn't be read/);
});

test("a GGUF model type ComfyUI-GGUF doesn't know says so plainly", () => {
  const failure = describeFailure({
    message: "ValueError: Unexpected architecture type in GGUF file: 'krea2'",
    nodeType: "UnetLoaderGGUF",
  });
  assert.equal(failure.title, "ComfyUI-GGUF can't load this model yet");
  assert.match(failure.hint, /safetensors/);
});

test("a Radiance LoRA refusal shows its own sentence, not a generic failure", () => {
  const message =
    "RadianceError: run failed\nloras: none of the adapters' modules is a module of this model (zimage_style.safetensors on krea2)";
  const failure = describeFailure({ message, nodeType: "RadianceSampler" });
  assert.equal(failure.title, "A LoRA doesn't fit this model");
  assert.equal(
    failure.summary,
    "loras: none of the adapters' modules is a module of this model (zimage_style.safetensors on krea2)",
  );
});

test("Radiance startup memory failures explain the model load and stay eligible for retry", () => {
  const message =
    "Radiance: model 'fasth3-8-step-v2-i8' could not be loaded: startup failed with out of memory (see the log)";
  const failure = describeFailure({ message });
  assert.equal(failure.title, "Radiance ran out of memory loading the model");
  assert.match(failure.hint, /worker's available memory/);
  assert.equal(failure.summary, message);
  assert.equal(failure.fix, "retry");
  assert.equal(failure.permanent, false);
});

test("an image transport failure names Radiance", () => {
  const failure = describeFailure({
    message: "Radiance: image connection failed while waiting for a response (ECONNRESET).",
  });
  assert.equal(failure.title, "Lost the connection to Radiance");
  assert.equal(failure.fix, "retry");
});

test("missing parts fail for good; a dropped connection or a full GPU may not", () => {
  const permanent = (message) => describeFailure({ message }).permanent;
  assert.equal(
    permanent("Node 'FancySampler' not found. The custom node may not be installed."),
    true,
  );
  assert.equal(permanent("Value not in list: ckpt_name: 'gone.safetensors'"), true);
  assert.equal(permanent("fetch failed"), false);
  assert.equal(permanent("torch.OutOfMemoryError: CUDA out of memory"), false);
  assert.equal(permanent("RuntimeError: something odd"), false);
});
