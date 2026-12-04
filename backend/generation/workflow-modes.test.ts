import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { Graph } from "../domain/workflow-modes.ts";
import type { LoraInfo } from "../lora/catalogue.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "studio-workflow-modes-"));
process.env.STUDIO_DATA_DIR = scratch;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const { metadataFromJson, saveImportedWorkflow, validateGraph } =
  await import("./custom-workflows.ts");
const { customWorkflowGraph } = await import("./graphs.ts");
const { inpaintNodes } = await import("../comfy/inpaint.ts");
const { mcpControls } = await import("../mcp/controls.ts");
const { inferModels } = await import("../model/models.ts");
const { sanitizeGenerateBody } = await import("./validation.ts");

const graph: Graph = {
  1: { class_type: "CLIPTextEncode", inputs: { text: "source negative" } },
  2: { class_type: "KSampler", inputs: { seed: 1, denoise: 0.65, negative: ["1", 0] } },
  3: { class_type: "LoadImage", inputs: { image: "example.png" } },
  4: { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "test" } },
  5: { class_type: "VAEDecode", inputs: {} },
  6: { class_type: "Power Lora Loader (rgthree)", inputs: {} },
};
const generate = structuredClone(graph);
delete generate[3];
generate[4].inputs.images = ["5", 0];
generate[2].inputs.denoise = 1;
generate[7] = { class_type: "BasicGuider", inputs: {} };
const controls: Record<string, { node: string; input: string }> = {
  prompt: { node: "1", input: "text" },
  seed: { node: "2", input: "seed" },
};
const raw = {
  graph,
  studio: {
    id: "mode-test",
    capabilities: { lora: true },
    loraStack: { adapter: "rgthree-power-v1", node: "6" },
    controls: {
      ...controls,
      negative: { node: "1", input: "text" },
      denoise: { node: "2", input: "denoise" },
      startImage: { node: "3", input: "image" },
    },
    imageModes: {
      generate: { graph: generate, controls, capabilities: { lora: true } },
      reference: {
        graph,
        controls: {
          ...controls,
          negative: { node: "1", input: "text" },
          denoise: { node: "2", input: "denoise" },
          startImage: { node: "3", input: "image" },
        },
        capabilities: { lora: true },
      },
    },
  },
};
const list = (required = {}) => ({ input: { required } });
const info = Object.fromEntries(
  [...Object.values(graph), ...Object.values(generate)].map((node) => [node.class_type, list()]),
);
info.LoraLoader = list({ lora_name: [["style.safetensors"]] });
info.KSampler = list({
  sampler_name: [["euler"]],
  scheduler: [["simple"]],
  denoise: ["FLOAT", { default: 1, min: 0, max: 1, step: 0.01 }],
});

saveImportedWorkflow(raw);

test("mode metadata derives controls independently and checks nodes used only by generation", () => {
  const workflow = metadataFromJson(raw);
  assert.equal(workflow.imageModes.generate.capabilities.negativePrompt, false);
  assert.equal(workflow.imageModes.generate.capabilities.denoise, false);
  assert.equal(workflow.imageModes.reference.capabilities.negativePrompt, true);
  assert.equal(workflow.imageModes.reference.capabilities.denoise, true);
  assert.ok(workflow.requiredNodes.includes("BasicGuider"));
  assert.equal(workflow.mediaInputs.length, 1);
});

test("custom profile discovery advertises installed LoRAs and compact mode capabilities", () => {
  const profile = inferModels(info).profiles.find((item) => item.id === "custom:mode-test");
  assert.ok(profile);
  assert.deepEqual(profile.options.loras, ["style.safetensors"]);
  assert.equal(profile.capabilities.negativePrompt, false);
  assert.equal(profile.capabilities.denoise, false);
  assert.equal(profile.imageModes!.generate.capabilities!.negativePrompt, false);
  assert.equal(profile.imageModes!.reference.capabilities!.negativePrompt, true);
  assert.equal(profile.mediaInputs!.length, 1);
  assert.ok(!("graph" in profile.imageModes!.generate));
  saveImportedWorkflow({
    ...raw,
    studio: { ...raw.studio, id: "no-loras", capabilities: { lora: false } },
  });
  assert.deepEqual(
    inferModels(info).profiles.find((item) => item.id === "custom:no-loras")!.options.loras,
    [],
  );
});

test("a reference mode advertises inpainting and keeps the submitted mask", () => {
  const withMaskNodes = {
    ...info,
    ...Object.fromEntries(inpaintNodes.map((name) => [name, list()])),
  };
  const model = "custom:mode-test";
  const profile = inferModels(withMaskNodes).profiles.find((item) => item.id === model);
  assert.ok(profile);
  const reference = { ...profile, ...profile.imageModes!.reference };
  assert.deepEqual(mcpControls(reference).mask_selection?.options, ["subject", "background"]);
  const mask = "data:image/png;base64,fixture";
  const request = {
    kind: "image",
    workflow: model,
    model,
    prompt: "A scene",
    referenceAssets: [{ slot: "reference", assetId: "image" }],
    inpaint: { mask },
  };
  assert.equal(sanitizeGenerateBody(request, withMaskNodes).inpaint?.mask, mask);
  assert.equal(sanitizeGenerateBody(request, info).inpaint, null);
});

test("mode selection reaches final graphs, preserves fixed generation denoise and binds reference LoRAs", async () => {
  const request = {
    kind: "image",
    workflow: "custom:mode-test",
    model: "custom:mode-test",
    prompt: "A scene",
    denoise: 0.3,
    loras: [{ name: "style.safetensors", strength: 0.5 }],
  };
  const generated = await customWorkflowGraph(sanitizeGenerateBody(request, info));
  validateGraph(generated);
  assert.ok(!generated[3]);
  assert.equal(generated[2].inputs.denoise, 1);
  assert.equal((generated[6].inputs.lora_1 as { lora: string }).lora, "style.safetensors");
  const checked = sanitizeGenerateBody(
    { ...request, referenceAssets: [{ slot: "reference", assetId: "image" }] },
    info,
  );
  Object.assign(checked.referenceAssets[0], { comfyName: "staged.png" });
  const referenced = await customWorkflowGraph(checked);
  validateGraph(referenced);
  assert.equal(referenced[3].inputs.image, "staged.png");
  assert.equal(referenced[2].inputs.denoise, 0.3);
});

test("a fixed-step profile sends no steps, so its graph keeps its own", () => {
  const body = sanitizeGenerateBody(
    {
      kind: "image",
      workflow: "custom:mode-test",
      model: "custom:mode-test",
      prompt: "A scene",
      steps: 30,
    },
    info,
  );
  assert.equal(body.steps, undefined);
});

test("an omitted denoise on a reference run keeps the reference mode's own", () => {
  const body = sanitizeGenerateBody(
    {
      kind: "image",
      workflow: "custom:mode-test",
      model: "custom:mode-test",
      prompt: "A scene",
      referenceAssets: [{ slot: "reference", assetId: "image" }],
    },
    info,
  );
  assert.equal(body.denoise, 0.65);
});

test("a size set only in the generate mode keeps presets on the family step", () => {
  const prepared = structuredClone(raw);
  Object.assign(prepared.studio, { id: "mode-sizes", family: "zimage" });
  prepared.studio.imageModes.generate.graph[8] = {
    class_type: "EmptyLatentImage",
    inputs: { width: 1024, height: 1024 },
  };
  prepared.studio.imageModes.generate.controls = {
    ...controls,
    width: { node: "8", input: "width" },
    height: { node: "8", input: "height" },
  };
  saveImportedWorkflow(prepared);
  const size = ["INT", { default: 1024, min: 16, max: 16384, step: 8 }];
  const sized = { ...info, EmptyLatentImage: list({ width: size, height: size }) };
  const profile = inferModels(sized).profiles.find((item) => item.id === "custom:mode-sizes");
  assert.ok(profile);
  assert.equal(profile.constraints.width.step, 16);
  assert.equal(profile.constraints.height.step, 16);
  assert.ok(profile.aspectPresets!.length > 1);
  for (const { w, h } of profile.aspectPresets!) assert.ok(w % 16 === 0 && h % 16 === 0);
});

test("recipe-owned graph adapters are not inspected as optional stack entries", async () => {
  const { optionalLoraIssue } = await import("../lora/catalogue.ts");
  const prepared = structuredClone(raw);
  prepared.studio.id = "fixed-accelerator";
  const fixed = {
    class_type: "LoraLoader",
    inputs: { lora_name: "recipe-accelerator.safetensors", strength_model: 1 },
  };
  prepared.graph["90"] = fixed;
  prepared.studio.imageModes.generate.graph["90"] = fixed;
  saveImportedWorkflow(prepared);
  const body = sanitizeGenerateBody(
    {
      kind: "image",
      workflow: "custom:fixed-accelerator",
      model: "custom:fixed-accelerator",
      prompt: "A scene",
    },
    info,
  );
  const infos = { "recipe-accelerator.safetensors": { role: "acceleration" } } as Record<
    string,
    LoraInfo
  >;
  assert.deepEqual(body.loras, []);
  assert.equal(optionalLoraIssue(body.loras, infos), "");
  const finalGraph = await customWorkflowGraph(body);
  assert.equal(finalGraph["90"].inputs.lora_name, "recipe-accelerator.safetensors");
});

test("trusted optional adapter policy validates conditioning and full publisher strength before generation", async () => {
  const prepared = structuredClone(raw);
  const recipe = { modelLabel: "H3", label: "Standard", conditioning: "FL2VA" };
  prepared.studio.id = "effect-policy";
  Object.assign(prepared.studio, { family: "minimax_h3", recipe });
  saveImportedWorkflow(prepared);
  const { loraCatalogue } = await import("../lora/info.ts");
  loraCatalogue().edit("loras/style.safetensors", {
    baseModel: "MiniMax H3",
    compatibility: { conditionings: ["FL2VA"], unlisted: "other" },
    strength: { min: -3, max: 10, step: 0.05 },
  });
  const request = {
    kind: "image",
    workflow: "custom:effect-policy",
    model: "custom:effect-policy",
    prompt: "A scene",
    loras: [{ name: "style.safetensors", strength: 10 }],
  };
  assert.equal(sanitizeGenerateBody(request, info).loras[0].strength, 10);
  // Trigger Words switched off, or the words chosen, stay with the run; anything else is refused.
  const toggled = (triggers: unknown) => ({
    ...request,
    loras: [{ name: "style.safetensors", strength: 10, triggers }],
  });
  assert.equal(sanitizeGenerateBody(toggled(false), info).loras[0].triggers, false);
  assert.equal("triggers" in sanitizeGenerateBody(toggled(true), info).loras[0], false);
  assert.deepEqual(sanitizeGenerateBody(toggled(["ohwx"]), info).loras[0].triggers, ["ohwx"]);
  assert.throws(() => sanitizeGenerateBody(toggled("off"), info), /Trigger Words on, off/);
  assert.throws(() => sanitizeGenerateBody(toggled([1]), info), /Trigger Words on, off/);
  assert.throws(
    () =>
      sanitizeGenerateBody(
        { ...request, loras: [{ name: "style.safetensors", strength: 11 }] },
        info,
      ),
    /supports strength -3 to 10/,
  );
  recipe.conditioning = "Ref2VA";
  saveImportedWorkflow(prepared);
  assert.throws(() => sanitizeGenerateBody(request, info), /conditioning variant/);
  assert.deepEqual(
    sanitizeGenerateBody(
      { ...request, loras: [{ name: "style.safetensors", strength: 10, enabled: false }] },
      info,
    ).loras,
    [],
  );
  loraCatalogue().edit("loras/style.safetensors", { compatibility: { conditionings: ["FL2VA"] } });
  assert.equal(sanitizeGenerateBody(request, info).loras[0].strength, 10);
  loraCatalogue().edit("loras/style.safetensors", {
    strength: { min: 0.123, max: 0.127, step: 0.001 },
  });
  for (const strength of [0.123, 0.125, 0.127])
    assert.equal(
      sanitizeGenerateBody({ ...request, loras: [{ name: "style.safetensors", strength }] }, info)
        .loras[0].strength,
      strength,
    );
});

test("runtime profiles expose owned prompting and select explicit image-mode guidance", () => {
  const prompting = {
    id: "profile-guide",
    summary: "Shared profile guidance",
    rules: ["Keep the subject"],
    sources: ["https://example.test/profile"],
    reviewed_on: "2026-10-16",
  };
  const generation = {
    ...prompting,
    summary: "Text generation guidance",
    mode: { id: "generate", example: "A tree" },
  };
  const reference = {
    ...prompting,
    summary: "Reference guidance",
    mode: { id: "reference", example: "Preserve the tree" },
  };
  saveImportedWorkflow({
    ...raw,
    studio: {
      ...raw.studio,
      id: "owned-prompting",
      prompting,
      imageModes: {
        generate: { ...raw.studio.imageModes.generate, prompting: generation },
        reference: { ...raw.studio.imageModes.reference, prompting: reference },
      },
    },
  });
  const profile = inferModels(info).profiles.find((item) => item.id === "custom:owned-prompting");
  assert.ok(profile);
  assert.deepEqual(profile.prompting, generation);
  assert.deepEqual(profile.imageModes!.generate.prompting, generation);
  assert.deepEqual(profile.imageModes!.reference.prompting, reference);
  assert.equal("graph" in profile.imageModes!.reference, false);
  saveImportedWorkflow({ ...raw, studio: { ...raw.studio, id: "inherited-prompting", prompting } });
  const inherited = inferModels(info).profiles.find(
    (item) => item.id === "custom:inherited-prompting",
  );
  assert.ok(inherited);
  assert.deepEqual(inherited.prompting, prompting);
  assert.equal(inherited.imageModes!.generate.prompting, undefined);
});

test("a profile without a CFG control (distilled) takes no CFG and records none", async () => {
  const profile = inferModels(info).profiles.find((item) => item.id === "custom:mode-test");
  assert.ok(profile);
  assert.equal(profile.capabilities.cfg, false);
  assert.equal(profile.imageModes!.generate.capabilities!.cfg, false);
  // CFG 3 on a distilled profile made photo-negative images: a stored one never reaches it.
  const body = sanitizeGenerateBody(
    {
      kind: "image",
      workflow: "custom:mode-test",
      model: "custom:mode-test",
      prompt: "A scene",
      cfg: 3,
    },
    info,
  );
  assert.equal(body.cfg, undefined);
  const generated = await customWorkflowGraph(body);
  assert.equal(generated[2].inputs.cfg, undefined);
});

test("a MOSS-Image edit drops the references it was not given from both encoders", async () => {
  const slots = [10, 11, 12, 13];
  const images = () =>
    Object.fromEntries(slots.map((id, index) => [`images.image_${index}`, [String(id + 10), 0]]));
  const encode = (prompt: string) => ({
    class_type: "TextEncodeMOSSImageEdit",
    inputs: { prompt, edit_format: "Moss-Image-Edit", vae: ["2", 0], ...images() },
  });
  const edit = {
    1: { class_type: "LoraLoaderModelOnly", inputs: { lora_name: "moss_image_edit.safetensors" } },
    2: { class_type: "VAELoader", inputs: {} },
    ...Object.fromEntries(
      slots.flatMap((id) => [
        [id, { class_type: "LoadImage", inputs: { image: "example.png" } }],
        [id + 10, { class_type: "ImageScaleToTotalPixels", inputs: { image: [String(id), 0] } }],
      ]),
    ),
    30: encode(""),
    31: encode("worst quality"),
    40: {
      class_type: "KSampler",
      inputs: { seed: 1, model: ["1", 0], positive: ["30", 0], negative: ["31", 0] },
    },
    41: { class_type: "SaveImage", inputs: { images: ["40", 0], filename_prefix: "moss" } },
  };
  const controls: Record<string, { node: string; input: string }> = {
    prompt: { node: "30", input: "prompt" },
    seed: { node: "40", input: "seed" },
  };
  saveImportedWorkflow({
    graph: generate,
    studio: {
      id: "moss-edit",
      family: "moss_image",
      controls: { prompt: { node: "1", input: "text" }, seed: { node: "2", input: "seed" } },
      mediaInputs: slots.map((id, index) => ({
        id: index ? `reference-${index + 1}` : "reference",
        kind: "image",
        required: !index,
        control: { node: String(id), input: "image" },
      })),
      imageModes: { reference: { graph: edit, controls } },
    },
  });
  const mossInfo = { ...info };
  for (const node of Object.values(edit as Graph)) mossInfo[node.class_type] ||= list();
  const body = sanitizeGenerateBody(
    {
      kind: "image",
      workflow: "custom:moss-edit",
      model: "custom:moss-edit",
      prompt: "Change only the coat to black wool.",
      referenceAssets: [{ slot: "reference", assetId: "image" }],
    },
    mossInfo,
  );
  Object.assign(body.referenceAssets[0], { comfyName: "staged.png" });
  const graph = await customWorkflowGraph(body);
  validateGraph(graph);
  assert.equal(graph[10].inputs.image, "staged.png");
  assert.match(graph[30].inputs.prompt as string, /Change only the coat/);
  for (const id of [11, 12, 13, 21, 22, 23]) assert.equal(graph[id], undefined);
  for (const id of [30, 31])
    assert.deepEqual(
      Object.keys(graph[id].inputs).filter((name) => name.startsWith("images.")),
      ["images.image_0"],
    );
});

test("optional video Start and End frames keep their slots independently", async () => {
  const keyframes = {
    graph: {
      start: { class_type: "LoadImage", inputs: { image: "example-start.png" } },
      end: { class_type: "LoadImage", inputs: { image: "example-end.png" } },
      h3: {
        class_type: "MiniMaxH3ImageToVideo",
        inputs: {
          prompt: "",
          length: 192,
          first_frame: ["start", 0],
          last_frame: ["end", 0],
        },
      },
      save: { class_type: "SaveVideo", inputs: { video: ["h3", 0], filename_prefix: "frames" } },
    },
    studio: {
      id: "optional-keyframes",
      kind: "video",
      family: "minimax_h3",
      controls: {
        prompt: { node: "h3", input: "prompt" },
        frames: { node: "h3", input: "length" },
        startImage: { node: "start", input: "image" },
      },
      mediaInputs: [
        {
          id: "reference",
          kind: "image",
          label: "Start",
          role: "start",
          control: { node: "start", input: "image" },
        },
        {
          id: "end",
          kind: "image",
          label: "End",
          role: "end",
          control: { node: "end", input: "image" },
        },
      ],
    },
  };
  saveImportedWorkflow(keyframes);
  const frameInfo = {
    ...info,
    LoadImage: list({ image: ["STRING"] }),
    MiniMaxH3ImageToVideo: list({
      prompt: ["STRING"],
      length: ["INT", { default: 192, min: 5, max: 3600, step: 17 }],
    }),
    SaveVideo: list(),
  };
  for (const slots of [[], ["reference"], ["end"], ["reference", "end"]]) {
    const body = sanitizeGenerateBody(
      {
        kind: "video",
        workflow: "custom:optional-keyframes",
        model: "custom:optional-keyframes",
        prompt: "The scene moves from Start towards End.",
        referenceAssets: slots.map((slot) => ({ slot, assetId: `asset-${slot}` })),
      },
      frameInfo,
    );
    for (const reference of body.referenceAssets)
      Object.assign(reference, { comfyName: `staged-${reference.slot}.png` });
    const final = await customWorkflowGraph(body);
    validateGraph(final);
    assert.equal(final.h3.inputs.prompt, body.prompt);
    for (const [slot, loader, input] of [
      ["reference", "start", "first_frame"],
      ["end", "end", "last_frame"],
    ]) {
      if (slots.includes(slot)) {
        assert.equal(final[loader].inputs.image, `staged-${slot}.png`);
        assert.deepEqual(final.h3.inputs[input], [loader, 0]);
      } else {
        assert.equal(final[loader], undefined);
        assert.equal(final.h3.inputs[input], undefined);
      }
    }
  }
  keyframes.studio.id = "linked-keyframes";
  Object.assign(keyframes.studio.mediaInputs[1], { follows: "reference" });
  saveImportedWorkflow(keyframes);
  await assert.rejects(
    customWorkflowGraph({
      kind: "video",
      workflow: "custom:linked-keyframes",
      prompt: "The scene moves towards End.",
      referenceAssets: [{ slot: "end", comfyName: "staged-end.png" }],
    }),
    /Add the preceding reference image/,
  );
});

test("a FastH3 Radiance profile takes no LoRAs, and MCP generate refuses them", async () => {
  const { prepareLoras } = await import("../mcp/controls.ts");
  const fast = (model: string, stack = {}) =>
    metadataFromJson({
      graph: { 1: { class_type: "RadianceVideoGenerate", inputs: { model, prompt: "" } } },
      studio: {
        id: model,
        kind: "video",
        controls: { model: { node: "1", input: "model" }, prompt: { node: "1", input: "prompt" } },
        loraStack: { adapter: "radiance-tags-v1", node: "1", max: 4, ...stack },
      },
    });
  assert.equal(fast("fasth3-8-step-v2-i8").capabilities.lora, false);
  assert.equal(fast("h3-v2-i8").capabilities.lora, true);
  assert.equal(fast("fasth3-8-step-v2-i8", { model: "h3-v2-bf16" }).capabilities.lora, true);
  const profile = {
    id: "fast",
    label: "FastH3",
    kind: "video" as const,
    capabilities: { lora: false },
  };
  assert.throws(() => prepareLoras(profile, {}, [{ name: "ink" }]), /FastH3 takes no LoRAs/);
});

test("an optional first frame on the generating node itself leaves text-to-video intact", async () => {
  const { selectImageMode } = await import("../domain/workflow-modes.ts");
  const graph = {
    1: { class_type: "RadianceVideoGenerate", inputs: { prompt: "", input_reference: "" } },
    2: { class_type: "SaveVideo", inputs: { video: ["1", 0] } },
  };
  const workflow = {
    kind: "video",
    graph,
    mediaInputs: [
      { id: "start", required: false, min: 0, control: { node: "1", input: "input_reference" } },
    ],
  };
  assert.deepEqual(selectImageMode(workflow, { referenceAssets: [] }).graph, graph);
});
