import assert from "node:assert/strict";
import test from "node:test";

import { metadataFromJson } from "./custom-workflows.js";

test("start image metadata is normalized into a media input", () => {
  const workflow = metadataFromJson({
    studio: {
      id: "legacy-edit",
      controls: {
        prompt: { node: "2", input: "prompt" },
        startImage: { node: "1", input: "image" },
      },
      capabilities: { startImageRequired: true },
    },
    1: { class_type: "LoadImage", inputs: { image: "example.png" } },
    2: { class_type: "TextEncodeQwenImageEditPlus", inputs: { prompt: "", image1: ["1", 0] } },
    3: { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "test" } },
  });
  assert.equal(workflow.capabilities.imageToImage, true);
  assert.equal(workflow.capabilities.startImageRequired, true);
  assert.equal(workflow.capabilities.defaultLoras, undefined);
  assert.equal(
    metadataFromJson({
      studio: { id: "plain", capabilities: { defaultLoras: false } },
      1: { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "test" } },
    }).capabilities.defaultLoras,
    false,
  );
  assert.deepEqual(workflow.mediaInputs[0].control, { node: "1", input: "image" });
});

test("the MOSS Radiance backend draws one image per request while its ComfyUI backend retains its batch", () => {
  const raw = {
    studio: {
      id: "moss-test",
      family: "moss_image",
      backend: "radiance",
      backends: {
        radiance: {
          graph: {
            1: {
              class_type: "RadianceImageGenerate",
              inputs: { model: "moss-image-sft-bf16dit", count: 2 },
            },
          },
          controls: { count: { node: "1", input: "count" } },
          capabilities: { batch: true },
        },
        comfyui: {
          graph: { 1: { class_type: "EmptyLatentImage", inputs: { batch_size: 2 } } },
          controls: { count: { node: "1", input: "batch_size" } },
        },
      },
    },
  };
  const radiance = metadataFromJson(raw);
  assert.equal(radiance.defaults.count, 2);
  assert.equal(radiance.controls.count, undefined);
  assert.equal(radiance.graph[1].inputs.count, 1);
  assert.equal(radiance.capabilities.batch, false);
  assert.equal(radiance.batchSize, 1);
  assert.equal(raw.studio.backends.radiance.graph[1].inputs.count, 2);
  const comfyui = metadataFromJson(raw, undefined, { backend: "comfyui" });
  assert.equal(comfyui.capabilities.batch, true);
  assert.equal(comfyui.batchSize, 8);
  assert.equal(comfyui.graph[1].inputs.batch_size, 2);
});

test("custom filename mappings expose one-image capacity without rewriting the saved declaration", () => {
  const raw = {
    studio: {
      id: "single-filename",
      mediaInputs: [
        { id: "reference", label: "Style", max: 8, control: { node: "1", input: "image" } },
      ],
    },
    graph: { 1: { class_type: "LoadImage", inputs: { image: "original.png" } } },
  };
  const workflow = metadataFromJson(raw);
  assert.equal(workflow.mediaInputs[0].max, 1);
  assert.match(workflow.metadataWarnings[0], /Style maps one image filename/);
  assert.equal(raw.studio.mediaInputs[0].max, 8);
  assert.equal(raw.graph[1].inputs.image, "original.png");
});

test("a guiding reference slot keeps its role and strength input; other slots take none", () => {
  const workflow = metadataFromJson({
    studio: {
      id: "style-guided",
      mediaInputs: [
        { id: "start", role: "start", control: { node: "1", input: "image" } },
        {
          id: "style",
          role: "style",
          control: { node: "2", input: "image" },
          strength: { node: "3", input: "strength" },
        },
        {
          id: "face",
          label: "Face",
          role: "identity",
          control: { node: "4", input: "image" },
          strength: { node: "5", input: "weight", min: 0, max: 1.5 },
        },
        {
          id: "extra",
          role: "reference",
          control: { node: "6", input: "image" },
          strength: { node: "3", input: "strength" },
        },
        { id: "clothes", role: "outfit", control: { node: "7", input: "image" } },
        { id: "stance", role: "pose", control: { node: "8", input: "image" } },
      ],
    },
    graph: {
      1: { class_type: "LoadImage", inputs: { image: "a.png" } },
      2: { class_type: "LoadImage", inputs: { image: "b.png" } },
      3: { class_type: "StyleModelApply", inputs: { strength: 0.6 } },
      4: { class_type: "LoadImage", inputs: { image: "c.png" } },
      5: { class_type: "ApplyPulid", inputs: { weight: 0.9 } },
      6: { class_type: "LoadImage", inputs: { image: "d.png" } },
      7: { class_type: "LoadImage", inputs: { image: "outfit.png" } },
      8: { class_type: "LoadImage", inputs: { image: "pose.png" } },
    },
  });
  const [start, style, face, extra, outfit, pose] = workflow.mediaInputs;
  assert.equal(start.role, "start");
  assert.equal(start.strength, undefined);
  // An unlabelled guiding slot reads as its role; its default is the graph's saved value.
  assert.equal(style.label, "Style");
  assert.deepEqual(style.strength, {
    node: "3",
    input: "strength",
    min: 0,
    max: 2,
    step: 0.05,
    default: 0.6,
  });
  assert.equal(face.label, "Face");
  assert.deepEqual(face.strength, {
    node: "5",
    input: "weight",
    min: 0,
    max: 1.5,
    step: 0.05,
    default: 0.9,
  });
  assert.equal(extra.role, "reference");
  assert.equal(extra.strength, undefined);
  assert.equal(outfit.role, "outfit");
  assert.equal(outfit.label, "Outfit");
  assert.equal(pose.role, "pose");
  assert.equal(pose.label, "Pose");
});

test("prepared recipe metadata preserves conditioning and exact adapter identities", () => {
  const recipe = {
    modelLabel: "MiniMax H3",
    conditioning: "Ref2VA",
    label: "PDD · 8-Step",
    adapters: ["ref-adapter.safetensors"],
  };
  const workflow = metadataFromJson(
    { studio: { id: "ref-pdd", recipe }, graph: {} },
    "recipe.json",
  );
  assert.deepEqual(workflow.recipe, recipe);
  assert.equal(workflow.profileId, "custom:ref-pdd");
});

test("profile-owned prompting metadata preserves structured guidance and only explicit mode overrides", () => {
  const prompting = {
    id: "researched-guide",
    summary: "Fixture guidance",
    rules: ["Keep the subject"],
    patterns: { subject: "A subject", setting: "A setting" },
    reviewed_on: "2026-10-16",
    extension: { future: true },
  };
  const reference = { ...prompting, summary: "Preserve the reference subject" };
  const raw = {
    graph: {},
    studio: {
      id: "prompting-metadata",
      prompting,
      imageModes: { generate: {}, reference: { prompting: reference } },
    },
  };
  const workflow = metadataFromJson(raw);
  assert.deepEqual(workflow.prompting, prompting);
  assert.equal(workflow.imageModes.generate.prompting, undefined);
  assert.deepEqual(workflow.imageModes.reference.prompting, reference);
  workflow.prompting.rules[0] = "A local edit";
  assert.equal(raw.studio.prompting.rules[0], "Keep the subject");
});

test("a mode on the profile's controls keeps its hidden settings", () => {
  const control = (input) => ({ node: "1", input });
  const workflow = metadataFromJson({
    graph: { 1: { class_type: "RadianceImageGenerate", inputs: { cfg: 1, steps: 4 } } },
    studio: {
      id: "lightning",
      controls: {
        cfg: control("cfg"),
        negative: control("negative_prompt"),
        steps: control("steps"),
      },
      capabilities: { cfg: false, negativePrompt: false, startImage: true, steps: false },
      imageModes: {
        generate: { mediaInputs: [] },
        own: { controls: { cfg: control("cfg") } },
      },
    },
  });
  const { generate, own } = workflow.imageModes;
  assert.equal(generate.capabilities.cfg, false);
  assert.equal(generate.capabilities.negativePrompt, false);
  assert.equal(generate.capabilities.steps, false);
  assert.equal(generate.capabilities.startImage, false);
  assert.equal(own.capabilities.cfg, true);
});

test("a synced profile's numbered reference slots chain into one stack", async () => {
  // A real FLUX.3 [klein] Base profile: ten "Reference Image" slots, none saying they belong together.
  const { readFile } = await import("node:fs/promises");
  const raw = JSON.parse(
    await readFile(
      new URL("./fixtures/profiles/flux3-klein-base-10-references.json", import.meta.url),
      "utf8",
    ),
  );
  const workflow = metadataFromJson(raw);
  assert.equal(workflow.mediaInputs.length, 10);
  assert.equal(workflow.mediaInputs[0].follows, undefined);
  workflow.mediaInputs
    .slice(1)
    .forEach((input, index) => assert.equal(input.follows, workflow.mediaInputs[index].id));
});

test("start and end frames and differently named slots stay separate", () => {
  const slot = (id, label, role) => ({
    id,
    kind: "image",
    label,
    ...(role ? { role } : {}),
    control: { node: "1", input: id },
  });
  const workflow = metadataFromJson({
    studio: {
      id: "frames",
      controls: { prompt: { node: "2", input: "prompt" } },
      mediaInputs: [
        slot("start", "Start Frame", "start"),
        slot("end", "End Frame", "end"),
        slot("style", "Style Image"),
        slot("subject", "Subject Image"),
      ],
    },
    1: { class_type: "LoadImage", inputs: { image: "a.png" } },
    2: { class_type: "CLIPTextEncode", inputs: { text: "" } },
    3: { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "t" } },
  });
  assert.deepEqual(
    workflow.mediaInputs.map((input) => input.follows),
    [undefined, undefined, undefined, undefined],
  );
  assert.deepEqual(
    workflow.mediaInputs.slice(0, 2).map((input) => input.role),
    ["start", "end"],
  );
});

test("the uncensored marker reaches the profile only when it is true", () => {
  assert.equal(
    metadataFromJson(
      { studio: { id: "uncensored", uncensored: true }, graph: {} },
      "uncensored.json",
    ).uncensored,
    true,
  );
  assert.equal(
    "uncensored" in
      metadataFromJson({ studio: { id: "plain", uncensored: "yes" }, graph: {} }, "plain.json"),
    false,
  );
});
