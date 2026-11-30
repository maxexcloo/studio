import crypto from "node:crypto";

import { activeLora } from "../shared/profiles.ts";
import { snapDimension } from "../shared/resolution.ts";
import { accountOutputSubfolder } from "./account-ownership.js";
import { getCustomWorkflow } from "./custom-workflows.js";
import { outputFolderName } from "./data-names.js";
import { inpaintGraph } from "./inpaint.js";
import { radianceLorasForBase, workflowLoraBase } from "./lora/radiance.js";
import { isRadianceNode, radianceNodeSizeStep } from "./providers/radiance.ts";
import { selectImageMode } from "./workflow-modes.js";

export function composeWorkflowPrompt(workflow, userPrompt = "") {
  const composition = workflow?.promptComposition;
  const prompt = String(userPrompt || "").trim();
  if (!composition) return prompt;
  const prefix = String(composition.prefix || "");
  const suffix = String(composition.suffix || "").trim();
  return `${prefix}${prompt}${suffix ? `\n\n${suffix}` : ""}`.trim();
}

function cloneGraph(graph) {
  return JSON.parse(JSON.stringify(graph || {}));
}

function setMappedInput(graph, mapping, value) {
  if (!mapping?.node || !mapping?.input || !graph[mapping.node]) return;
  graph[mapping.node].inputs ||= {};
  graph[mapping.node].inputs[mapping.input] = value;
}

async function applyMappedInputs(graph, workflow, body) {
  const controls = workflow.controls || {};
  const defaults = workflow.defaults || {};
  if (String(workflow.family || "").replaceAll("-", "_") === "minimax_h3") {
    const requested = Number(body.frames || defaults.frames || 124);
    body.frames = Math.max(124, Math.min(362, Math.round((requested - 5) / 17) * 17 + 5));
    body.fps = 24;
  }
  const values = {
    prompt: composeWorkflowPrompt(workflow, body.prompt),
    negative: body.negative || "",
    model: body.modelName || defaults.model || "",
    textEncoder: body.textEncoder || defaults.textEncoder || "",
    vae: body.vae || defaults.vae || "",
    clipType: body.clipType || defaults.clipType || "",
    weightDtype: body.weightDtype || defaults.weightDtype || "default",
    width: body.width != null ? Number(body.width) : undefined,
    height: body.height != null ? Number(body.height) : undefined,
    // A fixed-step or distilled profile sends no steps or CFG (validation.js), so its graph keeps its own.
    steps: body.steps == null || body.steps === "" ? undefined : Number(body.steps),
    cfg: body.cfg == null || body.cfg === "" ? undefined : Number(body.cfg),
    denoise: Number(body.denoise ?? 1),
    sampler: body.sampler || "",
    scheduler: body.scheduler || "",
    seed: Number(body.seed || crypto.randomInt(1, 2 ** 31)),
    count: Number(body.count || 1),
    frames: Number(body.frames || 0),
    fps: Number(body.fps || 0),
    duration: Number(body.duration || 0),
    resolution: body.resolution || "",
    rebalance: body.rebalance || "",
  };
  for (const [key, value] of Object.entries(values)) {
    if (value !== "" && value !== undefined && value !== null)
      setMappedInput(graph, controls[key], value);
  }
  for (const node of Object.values(graph)) {
    const step = radianceNodeSizeStep(node.class_type, node.inputs?.model);
    if (!step) continue;
    for (const key of ["width", "height"]) {
      const side = Number(node.inputs?.[key]);
      if (Number.isFinite(side) && side > 0) node.inputs[key] = snapDimension(side, { step });
    }
  }
  // Flux 2's schedule depends on the dimensions of the latent being sampled.
  for (const sampler of Object.values(graph)) {
    if (sampler.class_type !== "SamplerCustomAdvanced") continue;
    const scheduler = graph[sampler.inputs.sigmas?.[0]];
    const latentId = sampler.inputs.latent_image?.[0];
    const latent = graph[latentId];
    if (
      scheduler?.class_type !== "Flux2Scheduler" ||
      latent?.class_type !== "EmptyFlux2LatentImage"
    )
      continue;
    for (const dimension of ["width", "height"]) {
      if (controls[dimension]?.node === latentId && controls[dimension]?.input === dimension)
        scheduler.inputs[dimension] = latent.inputs[dimension];
    }
  }
  let mappedReference = false;
  for (const mediaInput of workflow.mediaInputs || []) {
    const reference = (body.referenceAssets || []).find((item) => item?.slot === mediaInput.id);
    if (reference?.comfyName && mediaInput.control) {
      setMappedInput(graph, mediaInput.control, reference.comfyName);
      mappedReference = true;
    }
    // A guiding slot's strength; without one the graph keeps its saved value.
    if (reference && mediaInput.strength && Number.isFinite(reference.strength))
      setMappedInput(graph, mediaInput.strength, reference.strength);
  }
  const stagedReference = (body.referenceAssets || []).find((item) => item?.comfyName)?.comfyName;
  if (!mappedReference && controls.startImage && stagedReference)
    setMappedInput(graph, controls.startImage, stagedReference);
}

function omitUnusedMossReferences(graph, workflow) {
  const unused = new Set();
  for (const { required, control } of workflow.mediaInputs || []) {
    const loader = graph[control?.node];
    if (
      !required &&
      control?.input === "image" &&
      loader?.class_type === "LoadImage" &&
      !loader.inputs?.image
    )
      unused.add(control.node);
  }
  if (!unused.size) return;
  for (const [id, node] of Object.entries(graph)) {
    const image = node.inputs?.image;
    if (
      node.class_type === "ImageScaleToTotalPixels" &&
      Array.isArray(image) &&
      unused.has(image[0])
    )
      unused.add(id);
  }
  for (const node of Object.values(graph)) {
    if (node.class_type !== "TextEncodeMOSSImageEdit") continue;
    const keys = Object.keys(node.inputs)
      .filter((key) => /^images\.image_\d+$/.test(key))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const kept = keys
      .map((key) => node.inputs[key])
      .filter((image) => !Array.isArray(image) || !unused.has(image[0]));
    if (keys.length === kept.length) continue;
    for (const key of keys) delete node.inputs[key];
    // ComfyUI's variable-length image input reads consecutively numbered links.
    for (const [index, image] of kept.entries()) node.inputs[`images.image_${index}`] = image;
  }
}

function enabledLoras(body, limit) {
  return Array.isArray(body.loras)
    ? body.loras.filter((item) => item?.name && activeLora(item)).slice(0, limit)
    : [];
}

function applyPowerLoraStack(graph, body, config) {
  if (!config) return;
  const node = graph[config.node];
  if (node?.class_type !== "Power Lora Loader (rgthree)") {
    throw new Error("The configured Power LoRA Loader is missing from this workflow.");
  }
  const inputs = (node.inputs ||= {});
  for (const key of Object.keys(inputs)) {
    if (/^lora_\d+$/i.test(key)) delete inputs[key];
  }
  for (const [index, lora] of enabledLoras(body, config.max).entries()) {
    inputs[`lora_${index + 1}`] = {
      on: true,
      lora: lora.name,
      strength: Number(lora.strength ?? 0.7),
    };
  }
}

function applyRgthreeLoraStack(graph, body, config) {
  if (!config || config.adapter !== "rgthree-stack-v1") return;
  const node = graph[config.node];
  if (node?.class_type !== "Lora Loader Stack (rgthree)") {
    throw new Error("The configured rgthree LoRA Stack is missing from this workflow.");
  }
  const inputs = (node.inputs ||= {});
  for (let index = 1; index <= config.max; index += 1) {
    const suffix = String(index).padStart(2, "0");
    inputs[`lora_${suffix}`] = "None";
    inputs[`strength_${suffix}`] = 1;
  }
  for (const [index, lora] of enabledLoras(body, config.max).entries()) {
    const suffix = String(index + 1).padStart(2, "0");
    inputs[`lora_${suffix}`] = lora.name;
    inputs[`strength_${suffix}`] = Number(lora.strength ?? 0.7);
  }
}

// Radiance takes the stack as one JSON string, sent as its request's `loras` (providers/radiance.ts), so the prompt text stays as written.
// LoRAs the profile itself names (a speed LoRA such as Lightning) stay first; the request's stack follows.
function applyRadianceLoraStacks(graph, body, workflow) {
  const stack = workflow.loraStack?.adapter === "radiance-tags-v1" ? workflow.loraStack : null;
  if (stack && !isRadianceNode(graph[stack.node]?.class_type))
    throw new Error("The configured Radiance node is missing from this workflow.");
  for (const [id, node] of Object.entries(graph)) {
    if (!isRadianceNode(node?.class_type)) continue;
    const inputs = (node.inputs ||= {});
    const fixed = JSON.parse(inputs.loras || "[]");
    const loraBase = id === stack?.node && workflowLoraBase(workflow, inputs.model);
    const chosen = loraBase?.accepts
      ? enabledLoras(body, stack.max).map(({ name, strength }) => ({
          name,
          strength: strength ?? 0.7,
        }))
      : [];
    const swapped = chosen.length && stack.model;
    if (swapped) inputs.model = stack.model;
    inputs.loras = JSON.stringify(
      radianceLorasForBase(
        [...fixed, ...(swapped ? stack.loras : []), ...chosen],
        workflow,
        inputs.model,
      ).map(({ name, strength }) => ({ name, strength: Number(strength ?? 1) })),
    );
  }
}

/**
 * Points every save node (SaveImage, SaveVideo, VHS_VideoCombine and anything
 * else with a filename_prefix) at Studio's output folder (data-names.js), or an account's folder.
 */
export function saveIntoStudioFolder(graph, ownerId = "") {
  const accountPrefix = accountOutputSubfolder(ownerId);
  for (const node of Object.values(graph || {})) {
    const inputs = node?.inputs;
    if (!inputs || !Object.hasOwn(inputs, "filename_prefix")) continue;
    // Only the name part is kept; a linked or empty prefix becomes a plain one.
    const name =
      typeof inputs.filename_prefix === "string"
        ? inputs.filename_prefix
            .split(/[\\/]/)
            .filter((part) => part && part !== "." && part !== "..")
            .pop()
        : "";
    inputs.filename_prefix = `${accountPrefix || outputFolderName}/${name || "output"}`;
  }
  return graph;
}

/**
 * Tags every save node's name with its run, so an exact repeat still saves a file of its own:
 * ComfyUI answers an unchanged graph from its cache with the earlier run's file, which Studio has
 * already moved into media. Only the save nodes rerun, not the sampling.
 */
export function nameSavesForRun(graph, runId) {
  const tag = String(runId)
    .replace(/[^\w-]/g, "")
    .slice(0, 8);
  for (const node of Object.values(graph || {}))
    if (typeof node?.inputs?.filename_prefix === "string")
      node.inputs.filename_prefix = `${node.inputs.filename_prefix}-${tag}`;
  return graph;
}

export async function customWorkflowGraph(body) {
  const installed = getCustomWorkflow(body.workflow, body.profileBackend);
  const workflow = installed && selectImageMode(installed, body);
  if (!workflow) throw new Error("This workflow isn't installed.");
  const graph = cloneGraph(workflow.graph);
  // Inpainting samples the crop around the painted part as the reference, at its own working size (inpaint.js).
  const inpaint = body.inpaint?.crop ? body.inpaint : null;
  const [first, ...others] = body.referenceAssets || [];
  await applyMappedInputs(
    graph,
    workflow,
    inpaint
      ? {
          ...body,
          width: inpaint.work.width,
          height: inpaint.work.height,
          referenceAssets: [{ ...first, comfyName: inpaint.crop }, ...others],
        }
      : body,
  );
  if (workflow.family === "moss_image") omitUnusedMossReferences(graph, workflow);
  if (inpaint) inpaintGraph(graph, inpaint, workflow.controls?.count ? Number(body.count) || 1 : 1);
  // ComfyUI's tiled decode: its default tiles, and for video 64 frames at a time.
  if (body.tiledDecode)
    for (const node of Object.values(graph))
      if (node.class_type === "VAEDecode")
        Object.assign(node, {
          class_type: "VAEDecodeTiled",
          inputs: {
            ...node.inputs,
            tile_size: 512,
            overlap: 64,
            temporal_size: 64,
            temporal_overlap: 8,
          },
        });
  if (workflow.loraStack?.adapter === "rgthree-stack-v1")
    applyRgthreeLoraStack(graph, body, workflow.loraStack);
  else if (workflow.loraStack?.adapter === "rgthree-power-v1")
    applyPowerLoraStack(graph, body, workflow.loraStack);
  applyRadianceLoraStacks(graph, body, workflow);
  return body.ownerId ? saveIntoStudioFolder(graph, body.ownerId) : graph;
}
