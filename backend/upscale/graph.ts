import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { type UpscaleQuality, upscaleQualities, upscaleTargets } from "../../shared/upscale.ts";
import { comfy, localOutputFile, optionsFor } from "../comfy/comfy.ts";
import { outputFolderName } from "../domain/data-names.ts";
import { digest } from "../domain/values.ts";
import type { Graph } from "../domain/workflow-modes.ts";
import type { getCustomWorkflow } from "../generation/custom-workflows.ts";
import { catalogueDownload } from "../model/catalogue-downloads.ts";
import { classifyModel } from "../model/families.ts";
import { families } from "../model/family-catalogue.ts";
import { videoPattern } from "../persistence/media-paths.ts";
import { seedVR2Nodes } from "./seedvr2.ts";
import { modelFiles, vaeFile } from "./weights.ts";

type NodeInfo = Record<string, unknown>;
type UpscaleSizing = { width?: unknown; height?: unknown; quality?: unknown; target?: unknown };
type UpscaleGraphInput = UpscaleSizing & {
  imageName?: unknown;
  mediaType?: string;
  faceDetail?: boolean;
  prompt?: unknown;
  seed?: unknown;
  sourceModel?: unknown;
  sourceSettings?: Record<string, unknown>;
};
type WorkerOptions = { worker?: string; stats?: unknown; now?: number };

// SeedVR2 restores detail rather than interpolating it, so the pipeline mirrors
// the reference workflow: soften the source with a lanczos pre-scale, then let
// the model rebuild the short side at the requested resolution.

/**
 * Each tier lists its DiT weights best first. Balanced prefers the mixed fp8
 * build: the plain 7B fp8 file shows artifacts the SeedVR2 authors fixed by
 * keeping the last block in fp16. The plain one still counts if the worker
 * already has it, so nobody re-downloads 8 GB for a small quality difference.
 */
const ditTiers = {
  fast: ["seedvr2_ema_3b_fp8_e4m3fn.safetensors"],
  balanced: [
    "seedvr2_ema_7b_fp8_e4m3fn_mixed_block35_fp16.safetensors",
    "seedvr2_ema_7b_fp8_e4m3fn.safetensors",
  ],
  high: ["seedvr2_ema_7b_fp16.safetensors"],
} as const;

// SeedVR2 keys its model cache by loader node ID, including across prompts.
const ditLoader = "studio_seedvr2_dit";
const vaeLoader = "studio_seedvr2_vae";
const upscaleCacheWindowMs = 10 * 60_000;
const lastUpscaleByWorker = new Map<string | undefined, number>();

export function noteWorkerUpscale(worker: string | undefined, now = Date.now()) {
  lastUpscaleByWorker.set(worker, now);
}

const presets = {
  fast: { preScale: 1, targetScale: 1.5, maxShort: 1280, blocksToSwap: 16, tileSize: 768 },
  // Smaller VAE tiles reduce memory peaks while an image model remains loaded.
  balanced: { preScale: 0.7, targetScale: 2, maxShort: 2048, blocksToSwap: 32, tileSize: 512 },
  high: { preScale: 0.7, targetScale: 3, maxShort: 2816, blocksToSwap: 36, tileSize: 512 },
};

const faceDetailNodeClasses = ["FaceDetailer", "UltralyticsDetectorProvider", "SAMLoader"];

export function normalizeQuality(value: unknown = ""): UpscaleQuality {
  const quality = String(value || "").toLowerCase();
  return upscaleQualities.find((tier) => tier === quality) ?? "balanced";
}

/**
 * What SeedVR2 can load, by the name its loader expects. The worker's node lists
 * what it has and downloads anything missing on first use, so its lists are
 * taken at their word.
 */
function available(info: NodeInfo) {
  return {
    dit: Array.from(optionsFor(info, "SeedVR2LoadDiTModel", "model"), String).filter((name) =>
      /seedvr2/i.test(name),
    ),
    vae: optionsFor(info, "SeedVR2LoadVAEModel", "model").map(String),
  };
}

const byBase = (list: readonly string[], file: string) =>
  list.find((name) => path.basename(name) === file);

/** The tier's own weight when present, then its alternates, then any SeedVR2 weight at all. */
function resolveDit(quality: UpscaleQuality, have: ReturnType<typeof available>) {
  for (const file of ditTiers[quality]) {
    const found = byBase(have.dit, file);
    if (found) return { file: found };
  }
  return have.dit[0]
    ? { file: have.dit[0], substituted: true }
    : { file: ditTiers[quality][0], missing: true };
}

export function availableUpscaleModel(quality: unknown, info: NodeInfo) {
  return resolveDit(normalizeQuality(quality), available(info)).file;
}

function resolveVae(have: ReturnType<typeof available>) {
  const found = byBase(have.vae, vaeFile) || have.vae[0];
  return found ? { file: found } : { file: vaeFile, missing: true };
}

/** The files this tier would download: its preferred DiT (unless a tier alternate is here) and the VAE. */
function requiredModelsFor(quality: unknown, info: NodeInfo) {
  const tier = ditTiers[normalizeQuality(quality)];
  const have = available(info);
  const ditPresent = tier.some((file) => byBase(have.dit, file));
  const ditFile = tier.find((file) => byBase(have.dit, file)) || tier[0];
  return (
    [
      { key: "dit", file: ditFile, present: ditPresent },
      { key: "vae", file: vaeFile, present: Boolean(byBase(have.vae, vaeFile) || have.vae.length) },
    ] as const
  ).map((model) => ({ ...model, ...modelFiles[model.file] }));
}

/** The Ultralytics face detector Face Detail loads, or undefined. */
function faceDetector(info: NodeInfo) {
  return Array.from(optionsFor(info, "UltralyticsDetectorProvider", "model_name"), String).find(
    (name) => /face/i.test(name),
  );
}

function faceDetectorDownload() {
  const { id, label, bytes } = catalogueDownload("detector:face_yolov8m:0")!;
  return { id, label, bytes };
}

function missingNodeClasses(info: NodeInfo, classes: readonly string[]) {
  return classes.filter((className) => !info?.[className]);
}

/**
 * Several packs ship nodes called SeedVR2-something with entirely different
 * class names. Reporting what is actually loaded turns "nodes missing" on a
 * machine that visibly has SeedVR2 into a diagnosis the user can act on.
 */
function detectedSeedVR2Nodes(info: NodeInfo) {
  return Object.keys(info || {})
    .filter((name) => /seedvr2/i.test(name))
    .sort();
}

export function upscaleStatus(info: NodeInfo = {}, quality: unknown = "balanced") {
  const normalized = normalizeQuality(quality);
  const missingNodes = missingNodeClasses(info, seedVR2Nodes);
  const have = available(info);
  const models = requiredModelsFor(normalized, info);
  const missingModels = models.filter((model) => !model.present);
  // A tier can still run on a weight the user already has, so only demand a
  // download when SeedVR2 has nothing at all to load.
  const canSubstitute = have.dit.length > 0 && have.vae.length > 0;
  return {
    quality: normalized,
    nodesInstalled: missingNodes.length === 0,
    missingNodes,
    detectedNodes: detectedSeedVR2Nodes(info),
    models: models.map(({ key, file, label, detail, bytes, present }) => ({
      key,
      file,
      label,
      detail,
      bytes,
      present,
    })),
    missingModels: missingModels.map((model) => model.key),
    downloadBytes: missingModels.reduce((sum, model) => sum + model.bytes, 0),
    needsDownload: missingModels.length > 0 && !canSubstitute,
    substituting: missingModels.length > 0 && canSubstitute,
    // The weight a substituting tier actually loads, so the UI can name it.
    fallbackFile:
      missingModels.length > 0 && canSubstitute
        ? path.basename(resolveDit(normalized, have).file)
        : "",
    ready: missingNodes.length === 0 && (missingModels.length === 0 || canSubstitute),
    faceDetail: {
      nodesInstalled: missingNodeClasses(info, faceDetailNodeClasses).length === 0,
      missingNodes: missingNodeClasses(info, faceDetailNodeClasses),
      detectors: optionsFor(info, "UltralyticsDetectorProvider", "model_name").map(String),
      samModels: optionsFor(info, "SAMLoader", "model_name").map(String),
      // The catalogue's face detector, for an administrator to download, while none is installed.
      ...(faceDetector(info) ? {} : { download: faceDetectorDownload() }),
    },
  };
}

/* ------------------------------------------------------------------- sizing */

function roundTo(value: number, step = 16) {
  return Math.max(step, Math.round(value / step) * step);
}

/**
 * Works from whatever the source happens to be: the short side sets the target,
 * the pre-scale keeps the model input inside a sane VRAM budget, and the output
 * is capped so a very large source cannot queue an impossible job. An explicit `target`
 * is the long side to reach instead, whatever the scale.
 */
export function upscalePlan({ width, height, quality = "balanced", target = 0 }: UpscaleSizing) {
  const normalized = normalizeQuality(quality);
  const preset = presets[normalized];
  const sourceWidth = Math.max(1, Math.round(Number(width) || 0));
  const sourceHeight = Math.max(1, Math.round(Number(height) || 0));
  const shortSide = Math.min(sourceWidth, sourceHeight);
  const longSide = Math.max(sourceWidth, sourceHeight);
  const aspect = longSide / shortSide;
  const goal = upscaleTargets.some((size) => size === Number(target))
    ? roundTo((shortSide * Number(target)) / longSide)
    : Math.min(roundTo(shortSide * preset.targetScale), preset.maxShort);
  const resolution = Math.max(goal, roundTo(shortSide));
  // Never hand the model an input so small that it has nothing to restore.
  const preScale = Math.min(1, Math.max(preset.preScale, 256 / shortSide));
  return {
    quality: normalized,
    preScale: Number(preScale.toFixed(3)),
    resolution,
    maxResolution: Math.ceil(resolution * aspect),
    blocksToSwap: preset.blocksToSwap,
    tileSize: preset.tileSize,
    sourceWidth,
    sourceHeight,
    estimatedWidth: sourceWidth >= sourceHeight ? Math.round(resolution * aspect) : resolution,
    estimatedHeight: sourceWidth >= sourceHeight ? resolution : Math.round(resolution * aspect),
    scale: Number((resolution / shortSide).toFixed(2)),
  };
}

/* -------------------------------------------------------------------- graph */

/**
 * The model file and loader settings a face-detail pass re-runs. An image from
 * an imported workflow records the workflow ("custom:…") as its model, so the
 * file and the text encoder's type come from what the workflow actually loads.
 */
export function faceDetailSource(
  item: { model?: unknown; settings?: Record<string, unknown> } | null | undefined,
  workflow: Pick<NonNullable<ReturnType<typeof getCustomWorkflow>>, "defaults"> | null = null,
) {
  const settings = { ...item?.settings };
  const model = String(item?.model || "");
  if (!model.startsWith("custom:")) return { sourceModel: model, sourceSettings: settings };
  const defaults = workflow?.defaults || {};
  const file = String(settings.modelName || defaults.model || "");
  const family = file ? families[classifyModel("unet", file).family] : null;
  return {
    sourceModel: file,
    sourceSettings: {
      ...settings,
      textEncoder: settings.textEncoder || defaults.textEncoder || "",
      vae: settings.vae || defaults.vae || "",
      // What it recorded may be the "wan" stand-in for an unset type; the graph and the file know better.
      clipType: defaults.clipType || family?.clipType || settings.clipType || "",
      weightDtype: settings.weightDtype || defaults.weightDtype || "",
    },
  };
}

/**
 * Faces are redrawn on the source image, before SeedVR2, and only when they
 * are small. After the upscale a face is already past guide_size, and with
 * force_inpaint Impact resets the crop's scale to 1 after clamping it to
 * max_size, so the model sampled a crop several thousand pixels wide, far
 * beyond what it was trained on, and baked in heavy pores, freckles and
 * wrinkles. A close-up already drawn at the model's own size is skipped.
 */
function faceDetailStack(
  graph: Graph,
  body: UpscaleGraphInput,
  imageSource: [string, number],
  info: NodeInfo,
): [string, number] {
  const settings = body.sourceSettings || {};
  const model = String(body.sourceModel || "");
  const textEncoder = String(settings.textEncoder || "");
  const vae = String(settings.vae || "");
  if (!model || !textEncoder || !vae) {
    throw new Error(
      "Face detail needs the image's model, text encoder and VAE, and this image doesn't record them.",
    );
  }
  const unets = optionsFor(info, "UNETLoader", "unet_name").map(String);
  if (unets.length && !unets.includes(model)) {
    throw new Error(
      `Face detail needs this image's model, ${model}, and ComfyUI doesn't have it. Turn off face detail to upscale this image.`,
    );
  }
  const detector = faceDetector(info);
  if (!detector)
    throw new Error("Face detail needs an Ultralytics face detector model for the Impact Pack.");
  const sam = Array.from(optionsFor(info, "SAMLoader", "model_name"), String).find(
    (name) => name && name !== "None",
  );
  graph["10"] = {
    class_type: "UNETLoader",
    inputs: { unet_name: model, weight_dtype: String(settings.weightDtype || "default") },
  };
  graph["11"] = {
    class_type: "CLIPLoader",
    inputs: { clip_name: textEncoder, type: String(settings.clipType || "wan"), device: "default" },
  };
  graph["12"] = { class_type: "VAELoader", inputs: { vae_name: vae } };
  graph["13"] = {
    class_type: "CLIPTextEncode",
    inputs: { text: String(body.prompt || ""), clip: ["11", 0] },
  };
  graph["14"] = { class_type: "ConditioningZeroOut", inputs: { conditioning: ["13", 0] } };
  graph["15"] = { class_type: "UltralyticsDetectorProvider", inputs: { model_name: detector } };
  if (sam)
    graph["16"] = { class_type: "SAMLoader", inputs: { model_name: sam, device_mode: "AUTO" } };
  graph["17"] = {
    class_type: "FaceDetailer",
    inputs: {
      image: imageSource,
      model: ["10", 0],
      clip: ["11", 0],
      vae: ["12", 0],
      positive: ["13", 0],
      negative: ["14", 0],
      bbox_detector: ["15", 0],
      ...(sam ? { sam_model_opt: ["16", 0] } : {}),
      guide_size: 1024,
      guide_size_for: true,
      max_size: 1024,
      seed: Number(body.seed || crypto.randomInt(1, 2 ** 31)),
      steps: Number(settings.steps || 4),
      cfg: Number(settings.cfg || 1),
      sampler_name: String(settings.sampler || "er_sde"),
      scheduler: String(settings.scheduler || "simple"),
      denoise: 0.3,
      feather: 5,
      noise_mask: true,
      force_inpaint: false,
      bbox_threshold: 0.5,
      bbox_dilation: 10,
      bbox_crop_factor: 3,
      sam_detection_hint: "center-1",
      sam_dilation: 0,
      sam_threshold: 0.93,
      sam_bbox_expansion: 0,
      sam_mask_hint_threshold: 0.7,
      sam_mask_hint_use_negative: "False",
      drop_size: 10,
      wildcard: "",
      cycle: 1,
      inpaint_model: false,
      noise_mask_feather: 20,
    },
  };
  return ["17", 0];
}

/**
 * A combo's choices wherever the node declares it. SeedVR2 makes
 * offload_device optional, and ComfyUI rejects any value outside the list,
 * so reading only the required inputs sent "cpu" to a Mac that offers
 * ["none", "mps"].
 */
function comboOptions(info: NodeInfo, nodeClass: string, key: string): string[] {
  const required = optionsFor(info, nodeClass, key);
  if (required.length) return required.map(String);
  const node = info?.[nodeClass] as { input?: { optional?: Record<string, unknown> } } | undefined;
  const input = node?.input?.optional?.[key];
  if (!Array.isArray(input)) return [];
  if (Array.isArray(input[0])) return input[0].map(String);
  if (Array.isArray(input[1]?.options)) return input[1].options.map(String);
  return [];
}

/**
 * The loaders list the devices this machine actually has (cuda:N, mps) and
 * whether a separate offload device exists. Block swapping needs one, and on
 * Apple silicon there is none, so it switches off there instead of failing.
 */
function devicesFor(info: NodeInfo, nodeClass: string) {
  const devices = comboOptions(info, nodeClass, "device");
  const offloads = comboOptions(info, nodeClass, "offload_device");
  const device =
    devices.find((name) => name !== "none" && name !== "cpu") || devices[0] || "cuda:0";
  const offload = offloads.length
    ? offloads.includes("cpu") && device !== "cpu"
      ? "cpu"
      : "none"
    : "cpu";
  return { device, offload };
}

export function upscaleGraph(
  body: UpscaleGraphInput,
  info: NodeInfo = {},
  { worker, stats, now = Date.now() }: WorkerOptions = {},
) {
  const plan = upscalePlan(body);
  const have = available(info);
  const dit = resolveDit(plan.quality, have);
  const vae = resolveVae(have);
  if (dit.missing || vae.missing) throw new Error("The SeedVR2 models aren't installed yet.");
  const ditDevices = devicesFor(info, "SeedVR2LoadDiTModel");
  const vaeDevices = devicesFor(info, "SeedVR2LoadVAEModel");
  const swap = ditDevices.offload !== "none";
  const ditBytes = modelFiles[path.basename(dit.file) as keyof typeof modelFiles]?.bytes;
  const vaeBytes = modelFiles[path.basename(vae.file) as keyof typeof modelFiles]?.bytes;
  const ram = (stats as { system?: { ram_total?: number; ram_free?: number } } | undefined)?.system;
  // SeedVR2 refuses to cache without an offload device. Free memory, not the total, since other
  // workers and Radiance share the host; unknown sizes or stats compare false.
  const keepModels =
    swap &&
    vaeDevices.offload !== "none" &&
    now - (lastUpscaleByWorker.get(worker) ?? -Infinity) < upscaleCacheWindowMs &&
    (ram?.ram_total ?? NaN) >= 32 * 1024 ** 3 &&
    (ram?.ram_free ?? NaN) >= 8 * ((ditBytes ?? NaN) + (vaeBytes ?? NaN));
  const graph: Graph = {};
  graph["1"] = { class_type: "LoadImage", inputs: { image: String(body.imageName || "") } };
  const video = body.mediaType === "video";
  if (video) {
    graph["1"] = { class_type: "LoadVideo", inputs: { file: String(body.imageName || "") } };
    graph["6"] = { class_type: "GetVideoComponents", inputs: { video: ["1", 0] } };
  }
  const source = video
    ? ["6", 0]
    : body.faceDetail
      ? faceDetailStack(graph, body, ["1", 0], info)
      : ["1", 0];
  Object.assign(graph, {
    2: {
      class_type: "ImageScaleBy",
      inputs: { image: source, upscale_method: "bicubic", scale_by: plan.preScale },
    },
    [ditLoader]: {
      class_type: "SeedVR2LoadDiTModel",
      inputs: {
        model: dit.file,
        device: ditDevices.device,
        blocks_to_swap: swap ? plan.blocksToSwap : 0,
        swap_io_components: swap,
        offload_device: ditDevices.offload,
        cache_model: keepModels,
        attention_mode: "sdpa",
      },
    },
    [vaeLoader]: {
      class_type: "SeedVR2LoadVAEModel",
      inputs: {
        model: vae.file,
        device: vaeDevices.device,
        encode_tiled: true,
        encode_tile_size: plan.tileSize,
        encode_tile_overlap: 128,
        decode_tiled: true,
        decode_tile_size: plan.tileSize,
        decode_tile_overlap: 128,
        tile_debug: "false",
        offload_device: vaeDevices.offload,
        cache_model: keepModels,
      },
    },
    5: {
      class_type: "SeedVR2VideoUpscaler",
      inputs: {
        image: ["2", 0],
        dit: [ditLoader, 0],
        vae: [vaeLoader, 0],
        seed: Number(body.seed || crypto.randomInt(1, 2 ** 31)),
        resolution: plan.resolution,
        max_resolution: plan.maxResolution,
        batch_size: video ? 5 : 1,
        uniform_batch_size: false,
        // LAB can corrupt SeedVR2 output on AMD GPUs despite a successful run.
        color_correction: "wavelet",
        temporal_overlap: 0,
        prepend_frames: 0,
        input_noise_scale: 0,
        latent_noise_scale: 0,
        offload_device: devicesFor(info, "SeedVR2VideoUpscaler").offload,
        enable_debug: false,
      },
    },
  });
  if (video) {
    graph["7"] = {
      class_type: "CreateVideo",
      inputs: { images: ["5", 0], audio: ["6", 1], fps: ["6", 2], codec: "none" },
    };
    graph["9"] = {
      class_type: "SaveVideo",
      inputs: {
        video: ["7", 0],
        filename_prefix: `${outputFolderName}/upscale`,
        format: "mp4",
        "format.codec": "h264",
      },
    };
  } else {
    graph["9"] = {
      class_type: "SaveImage",
      inputs: { images: ["5", 0], filename_prefix: `${outputFolderName}/upscale` },
    };
  }
  // The weight it runs on, which is what its timing is learned by (domain/upscale-timing.ts).
  return { graph, plan: { ...plan, model: dit.file } };
}

/** A link inside the upscale's own graph, renamed into the run's graph; its LoadImage becomes `source`. */
function relink(value: unknown, prefix: string, source: unknown) {
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    Number.isInteger(value[1])
  ) {
    const [id, slot] = value;
    if (id === "1") return source;
    if (id === ditLoader || id === vaeLoader) return value;
    return [`${prefix}${id}`, slot];
  }
  return value;
}

/**
 * Smart upscale inside a run's own graph: SeedVR2 takes the decoded picture
 * straight from each save node, so it upscales the moment the picture exists,
 * in the same ComfyUI prompt, before any run queued behind it can start. The
 * save node stays where it is (ComfyUI runs output nodes first), so a stopped
 * or failed upscale still leaves the picture at its generated size on disk.
 * Returns the new graph and which save each upscale belongs to, or null when
 * the graph saves no image.
 */
export function embedUpscale(
  graph: Graph,
  body: UpscaleGraphInput,
  info: NodeInfo = {},
  { phase = "", worker, stats }: WorkerOptions & { phase?: string } = {},
) {
  const saves = Object.entries(graph || {}).filter(
    ([, node]) => node?.class_type === "SaveImage" && Array.isArray(node.inputs?.images),
  );
  if (!saves.length) return null;
  const next: Graph = { ...graph };
  const pairs: { base: string; upscale: string }[] = [];
  let plan: ReturnType<typeof upscaleGraph>["plan"] | null = null;
  for (const [index, [saveId, save]] of saves.entries()) {
    const prefix = `studio_up${index}_`;
    const built = upscaleGraph({ ...body, imageName: "" }, info, { worker, stats });
    plan = built.plan;
    for (const [id, node] of Object.entries(built.graph)) {
      if (id === "1") continue;
      const inputs = Object.fromEntries(
        Object.entries(node.inputs || {}).map(([key, value]) => [
          key,
          relink(value, prefix, save.inputs.images),
        ]),
      );
      const shared = id === ditLoader || id === vaeLoader;
      const embedded = {
        ...node,
        inputs,
        _meta: {
          title: "Smart upscale",
          studioUpscale: true,
          ...(phase ? { studioPhase: phase } : {}),
        },
      };
      next[shared ? id : `${prefix}${id}`] = embedded;
    }
    pairs.push({ base: saveId, upscale: `${prefix}9` });
  }
  return { graph: next, pairs, plan };
}

/** Stage the original local video on `worker`; the gallery keeps its audio and frame rate. */
export async function uploadUpscaleVideoSource(worker: string | undefined, item: { url?: string }) {
  const url = new URL(String(item.url || ""), "http://localhost");
  if (url.pathname !== "/comfy/view")
    throw new Error("The original video is not a ComfyUI output.");
  const name = url.searchParams.get("filename") || "";
  const file = localOutputFile(
    name,
    url.searchParams.get("subfolder") || "",
    url.searchParams.get("type") || "output",
  );
  if (!file) throw new Error("The original video file is missing.");
  const extension = path.extname(name).toLowerCase();
  if (!videoPattern.test(extension))
    throw new Error("Only MP4, WebM, MOV, MKV and M4V videos can be upscaled.");
  const buffer = fs.readFileSync(file);
  const filename = `studio-upscale-${digest(buffer).slice(0, 32)}${extension}`;
  const form = new FormData();
  form.append("image", new Blob([buffer]), filename);
  form.append("type", "input");
  form.append("overwrite", "false");
  const uploaded = await comfy<{ name?: string }>(worker, "/upload/image", {
    method: "POST",
    body: form,
  });
  return uploaded.name || filename;
}
