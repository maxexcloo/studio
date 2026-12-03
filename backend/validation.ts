import {
  type LoraBase,
  activeLora,
  loraDefaultStrength,
  maxLoras,
  slotMedia,
} from "../shared/profiles.ts";
import type { GenerationInput } from "../shared/queue.ts";
import { isResolution, snapDimension } from "../shared/resolution.ts";
import { missingNodes, nodeRange, optionsFor } from "./comfy/comfy.js";
import { getCustomWorkflow } from "./custom-workflows.ts";
import { hasReferenceImage, resolveImageMode } from "./domain/workflow-modes.ts";
import { optionalLoraPolicyIssue } from "./lora/catalogue.js";
import { catalogueLoraInfo } from "./lora/info.js";
import { keptTriggers, recommendedNegative } from "./lora/prompts.ts";
import { workflowLoraBase } from "./lora/radiance.js";
import { inferModels, workflowFamilyStep } from "./model/models.ts";
import { checkGuideFrame, radianceImageFits, radianceSongGuide } from "./providers/radiance.ts";

type Range = ReturnType<typeof nodeRange>;
type Input = GenerationInput & {
  inpaint?: { mask?: unknown; strength?: unknown; feather?: unknown };
  audioGuide?: { assetId?: unknown; frame?: unknown } | null;
};
type ReferenceProfile = {
  capabilities?: { startImage?: boolean };
  mediaInputs?: readonly {
    id: string;
    label?: string;
    kind?: string;
    required?: boolean;
    min?: number;
    max?: number;
    strength?: Range;
  }[];
};
type Profile = ReferenceProfile & {
  displayName?: string;
  label?: string;
  loraBase?: LoraBase | null;
  maxLoras?: number;
  capabilities: Record<string, boolean>;
  defaults: Record<string, unknown> & { fps?: number };
  constraints: Record<string, Range>;
  options: Record<string, unknown[]>;
  workflow: string;
  model: string;
  kind: string;
  prompting?: unknown;
  imageModes?: Partial<Record<"reference" | "generate", Partial<Profile>>>;
};
type Workflow = ReferenceProfile & {
  backend?: string;
  kind: string;
  graph?: Record<string, { class_type?: string }>;
  controls?: { model?: { node?: string | number; input?: string } };
  defaults?: Record<string, unknown>;
  capabilities?: Record<string, boolean>;
  requiredNodes?: string[];
  loraStack?: { max?: number; adapter?: string; model?: string } | null;
  promptComposition?: { policy: string; version: number } | null;
};
type LoraSelection = { name?: unknown; enabled?: unknown; strength?: unknown; triggers?: unknown };
type NodeInfo = Record<string, unknown>;

function clampNumber(value: unknown, fallback: unknown, min: unknown, max: unknown) {
  const number = Number(value);
  const safeFallback = Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
  const safeMin = Number.isFinite(Number(min)) ? Number(min) : -Number.MAX_SAFE_INTEGER;
  const safeMax = Number.isFinite(Number(max)) ? Number(max) : Number.MAX_SAFE_INTEGER;
  if (!Number.isFinite(number)) return safeFallback;
  return Math.max(safeMin, Math.min(safeMax, number));
}

function clampInteger(value: unknown, fallback: unknown, min: unknown, max: unknown) {
  return Math.round(clampNumber(value, fallback, min, max));
}

function snapNumber(value: unknown, fallback: unknown, range: Range = {}) {
  const step = Number(range.step || 1) || 1;
  const min = Number.isFinite(Number(range.min)) ? Number(range.min) : -Number.MAX_SAFE_INTEGER;
  const max = Number.isFinite(Number(range.max)) ? Number(range.max) : Number.MAX_SAFE_INTEGER;
  const base = clampNumber(value, fallback, min, max);
  // Steps count from the minimum, as ComfyUI's own inputs do (H3: 124, 141, … 345).
  const offset = Number(range.offset ?? (Number.isFinite(Number(range.min)) ? range.min : 0));
  // Rounded to the step's and offset's decimals, dropping float noise (0.6, not 0.6000000000000085).
  const places = Math.max(...[step, offset].map((n) => String(n).split(".")[1]?.length ?? 0));
  const snapped = Number((Math.round((base - offset) / step) * step + offset).toFixed(places));
  return Math.max(min, Math.min(max, snapped));
}

function snapInteger(value: unknown, fallback: unknown, range: Range = {}) {
  return Math.round(snapNumber(value, fallback, range));
}

/** Video frames the worker can't render are refused, never moved to the nearest length it can. */
function videoFrames(value: unknown, range: Range = {}) {
  if (value === undefined || value === null || value === "")
    return snapInteger(value, range.default, range);
  const frames = Number(value);
  const { min = 1, max = Number.MAX_SAFE_INTEGER, step = 1 } = range;
  const offset = Number(range.offset ?? min);
  if (!Number.isInteger(frames) || frames < min || frames > max || (frames - offset) % step)
    throw new Error(
      step > 1
        ? `Frames must be from ${min} to ${max} in steps of ${step}.`
        : `Frames must be from ${min} to ${max}.`,
    );
  return frames;
}

function ensureOption(
  info: NodeInfo,
  node: string | undefined,
  key: string,
  value: unknown,
  label: string,
) {
  const selected = String(value || "");
  if (!selected) throw new Error(`${label} is required for this workflow.`);
  const options = optionsFor(info, node, key);
  if (options.length && !options.includes(selected)) {
    throw new Error(`${label} “${selected}” isn't available in ComfyUI.`);
  }
}

function sanitizeLoras(
  input: Input,
  info: NodeInfo,
  profile: Profile,
  { limit = maxLoras, adapter }: { limit?: number; adapter?: string } = {},
) {
  const raw = (Array.isArray(input.loras) ? input.loras : []) as (LoraSelection | null)[];
  const requested = raw.filter(
    (item): item is LoraSelection => Boolean(item?.name) && activeLora(item),
  );
  if (requested.length && profile?.loraBase?.accepts === false)
    throw new Error(optionalLoraPolicyIssue(requested[0], null, profile));
  if (!profile?.capabilities?.lora) return [];
  const installed = optionsFor(info, "LoraLoader", "lora_name");
  if (!installed.length) {
    if (requested.length)
      throw new Error(
        "The worker has no LoRA inventory. Rescan models before submitting this stack.",
      );
    return [];
  }
  const strengthRange = nodeRange(info, "LoraLoader", "strength_model", {
    default: 0.7,
    min: -100,
    max: 100,
    step: 0.01,
  });
  const sanitized = [];
  for (const item of requested) {
    const name = String(item.name || "").trim();
    if (!name) continue;
    if (!installed.includes(name)) throw new Error(`LoRA “${name}” isn't available in ComfyUI.`);
    const loraInfo = catalogueLoraInfo(name);
    const fallback = loraDefaultStrength(loraInfo);
    const strength = loraInfo?.strengthRange
      ? clampNumber(item.strength, fallback, strengthRange.min, strengthRange.max)
      : snapNumber(item.strength, fallback, strengthRange);
    if (strength === 0) continue;
    if (sanitized.length >= limit)
      throw new Error(
        `${profile.displayName || profile.label || "This model"} takes at most ${limit} enabled LoRAs. Disable or remove LoRAs, or choose another backend.`,
      );
    const issue = optionalLoraPolicyIssue({ name, strength }, loraInfo, {
      ...profile,
      loraAdapter: adapter,
    });
    if (issue) throw new Error(issue);
    const words =
      Array.isArray(item.triggers) && item.triggers.every((word) => typeof word === "string");
    if (item.triggers !== undefined && typeof item.triggers !== "boolean" && !words)
      throw new Error(`LoRA “${name}” needs Trigger Words on, off or a list of words.`);
    sanitized.push({ name, enabled: true, strength, ...keptTriggers(item.triggers) });
  }
  return sanitized;
}

/**
 * A painted mask on the first reference: only for a profile that can inpaint,
 * with a reference to paint on. The mask itself is checked when it is read
 * (inpaint.ts); here only its shape and the two settings.
 */
function sanitizeInpaint(input: Input, profile: Profile, references: number) {
  const inpaint = input.inpaint;
  const mask = String(inpaint?.mask || "");
  if (!mask || !profile.capabilities.inpaint || !references) return null;
  if (!mask.startsWith("data:image/png;base64,"))
    throw new Error("The painted mask didn't come through. Paint it again.");
  const strength = Number(inpaint?.strength);
  const feather = Number(inpaint?.feather);
  return {
    mask,
    strength: Number.isFinite(strength)
      ? Math.round(Math.min(1, Math.max(0.05, strength)) * 100) / 100
      : 1,
    feather: Number.isFinite(feather) ? Math.min(1, Math.max(0, feather)) : 0.4,
  };
}

export function validateReferenceSlots(
  references: readonly { slot?: string }[],
  profile: ReferenceProfile,
) {
  const slots = profile.mediaInputs || [];
  // Plain img2img advertises one start image through its capability rather than named slots.
  if (!slots.length && profile.capabilities?.startImage) {
    if (references.length > 1) throw new Error("The selected model accepts at most 1 image.");
    return;
  }
  for (const reference of references) {
    if (!slots.some((slot) => slot.id === reference.slot))
      throw new Error(`The selected model does not accept reference slot "${reference.slot}".`);
  }
  for (const slot of slots) {
    const supplied = references.filter((reference) => reference.slot === slot.id).length;
    const minimum = Number(slot.min || (slot.required ? 1 : 0));
    const maximum = Number(slot.max || 1);
    if (supplied < minimum)
      throw new Error(`${slot.label || "Reference image"} is required for this workflow.`);
    if (supplied > maximum) {
      const noun = slotMedia(slot) === "image" ? "image" : "video";
      throw new Error(
        `${slot.label || "Reference image"} accepts at most ${maximum} ${noun}${maximum === 1 ? "" : "s"}.`,
      );
    }
  }
}

/** The models a workflow's model input takes on the worker. */
const listedModels = (info: NodeInfo, workflow: Pick<Workflow, "graph" | "controls">): string[] => {
  const control = workflow.controls?.model;
  const node = control?.node && workflow.graph?.[control.node];
  return optionsFor(info, node ? node.class_type : undefined, control?.input);
};

/** A paired two-GPU image model for a batch, including jobs split by the provider's batch limit. */
export function dualGpuImageModel(
  body: GenerationInput & { count: number; loras?: unknown[] },
  models: { id: string; tp?: number }[] | undefined,
  splitBatch = false,
) {
  if (
    body.kind !== "image" ||
    (!splitBatch && body.count < 2) ||
    body.loras?.length ||
    !models?.some(({ id, tp }) => id === body.modelName && tp === 1)
  )
    return;
  const workflow = getCustomWorkflow(body.workflow, body.profileBackend as string | undefined);
  if (!workflow || !resolveImageMode(workflow, body).controls?.model) return;
  return [`${body.modelName}-fast`, `${body.modelName}-refs`].find((twin) =>
    models.some(({ id, tp }) => id === twin && tp === 2),
  );
}

/** Whether every other open job on a worker runs the same profile and LoRAs as `job`. */
export function sameModelPeers(
  job: { input?: GenerationInput },
  others: readonly { input?: GenerationInput }[],
) {
  const model = (item: { input?: GenerationInput }) =>
    JSON.stringify([item.input?.profileId, item.input?.profileBackend, item.input?.loras || []]);
  return others.every((other) => model(other) === model(job));
}

/** The negative a submission without one gets: the guide's recommended one with its LoRAs' own. */
export const filledNegative = (
  guide: unknown,
  profile: Pick<Profile, "capabilities">,
  cfg: number | undefined,
  loras: { name: string }[] = [],
) =>
  recommendedNegative(guide, {
    cfg,
    takesNegative: profile.capabilities?.negativePrompt !== false,
    stack: loras,
    infos: Object.fromEntries(loras.map(({ name }) => [name, catalogueLoraInfo(name)])),
  });

export function sanitizeGenerateBody(
  input: Input = {},
  info: NodeInfo = {},
  stats: { radiance?: Parameters<typeof radianceSongGuide>[0] } = {},
  prompting: (profile: Profile) => unknown = (profile) => profile.prompting,
) {
  const kind = input.kind === "video" ? "video" : "image";
  const workflow = String(input.workflow || "");
  const installed: Workflow | null = workflow.startsWith("custom:")
    ? getCustomWorkflow(workflow, input.profileBackend as string | undefined)
    : null;
  const customWorkflow = installed && resolveImageMode(installed, input);
  const prompt = String(input.prompt || "").trim();
  if (!prompt) throw new Error("Enter a prompt.");
  if (!String(input.model || "").trim()) throw new Error("Choose a supported model first.");
  if (!customWorkflow) throw new Error("There's no workflow for this model.");
  if (kind !== customWorkflow.kind) throw new Error(`The selected model isn't a ${kind} workflow.`);
  const referenceAssets = Array.isArray(input.referenceAssets)
    ? input.referenceAssets
        .map((item) => {
          const slot =
            String(item?.slot || "reference")
              .replace(/[^a-z0-9._-]/gi, "")
              .slice(0, 80) || "reference";
          // A strength only where the slot maps one (a guiding role), within its range.
          const range = customWorkflow.mediaInputs?.find((input) => input.id === slot)?.strength;
          return {
            slot,
            assetId: String(item?.assetId || "").slice(0, 2048),
            source: String(item?.source || "").slice(0, 40),
            ...(range && item?.strength != null && item.strength !== ""
              ? { strength: snapNumber(item.strength, range.default, range) }
              : {}),
          };
        })
        .filter((item) => item.assetId)
    : [];
  validateReferenceSlots(referenceAssets, customWorkflow);
  const missing = missingNodes(info, customWorkflow.requiredNodes);
  if (missing.length)
    throw new Error(`ComfyUI is missing nodes this model needs: ${missing.join(", ")}`);
  const profiles: Profile[] =
    inferModels(info, stats, {
      profileBackends: installed?.backend ? { [workflow]: installed.backend } : {},
    }).profiles || [];
  const available = profiles.find(
    (item) => item.kind === kind && item.workflow === workflow && item.model === input.model,
  );
  if (!available)
    throw new Error("The worker doesn't list this model. Rescan models and try again.");
  const selected = available.imageModes?.[hasReferenceImage(input) ? "reference" : "generate"];
  // A mode leaves out (undefined or "") what its graph lacks, so the profile's own default shows through.
  const profile = {
    ...available,
    ...selected,
    defaults: {
      ...available.defaults,
      ...Object.fromEntries(
        Object.entries(selected?.defaults || {}).filter(
          ([, value]) => value !== undefined && value !== "",
        ),
      ),
    },
  };
  if (
    customWorkflow?.controls?.model?.node &&
    customWorkflow?.controls?.model?.input &&
    (input.modelName || customWorkflow.defaults?.model)
  ) {
    const classType = customWorkflow.graph?.[customWorkflow.controls.model.node]?.class_type;
    ensureOption(
      info,
      classType,
      customWorkflow.controls.model.input,
      input.modelName || customWorkflow.defaults?.model,
      "Model",
    );
  }
  // A run without its own, such as one references moved off a text-only backend, takes the profile's.
  const textEncoder = String(input.textEncoder || customWorkflow.defaults?.textEncoder || "");
  const vae = String(input.vae || customWorkflow.defaults?.vae || "");
  if (customWorkflow.capabilities?.textEncoder) {
    ensureOption(info, "CLIPLoader", "clip_name", textEncoder, "Text encoder");
  }
  if (customWorkflow.capabilities?.vae) {
    ensureOption(info, "VAELoader", "vae_name", vae, "VAE");
  }
  if (input.sampler) ensureOption(info, "KSampler", "sampler_name", input.sampler, "Sampler");
  if (input.scheduler) ensureOption(info, "KSampler", "scheduler", input.scheduler, "Scheduler");

  const latentNode = "EmptyLatentImage";
  const widthRange = nodeRange(info, latentNode, "width", {
    default: kind === "video" ? 512 : 1024,
    min: 16,
    max: 16384,
  });
  const heightRange = nodeRange(info, latentNode, "height", {
    default: kind === "video" ? 288 : 1024,
    min: 16,
    max: 16384,
  });
  const countRange = nodeRange(info, latentNode, "batch_size", { default: 1, min: 1, max: 8 });
  // Imported workflows can bind these controls to different nodes or fix their frame rate.
  const frameRange = customWorkflow
    ? profile.constraints.frames
    : nodeRange(info, latentNode, "length", { default: 33, min: 1, max: 16384 });
  const fpsRange = customWorkflow
    ? { default: profile.defaults.fps || 16, ...profile.constraints.fps }
    : nodeRange(info, "CreateVideo", "fps", { default: 16, min: 1, max: 120 });
  const stepsRange = nodeRange(info, "KSampler", "steps", {
    default: kind === "video" ? 12 : 8,
    min: 1,
    max: 10000,
  });
  const cfgRange = profile.constraints.cfg;
  const denoiseRange = nodeRange(info, "KSampler", "denoise", { default: 1, min: 0, max: 1 });
  // A missing value takes the profile's default, never ComfyUI's generic node default (CFG 8, denoise 1).
  const fallback = (key: string, range: Range) => profile.defaults[key] ?? range.default;

  const resolutions = profile.options.resolutions || [];
  const resolution = profile.capabilities.resolution
    ? String(input.resolution || profile.defaults.resolution || "")
    : "";
  if (profile.capabilities.resolution && !resolutions.includes(resolution))
    throw new Error("Choose a supported resolution for this model.");
  const rebalance = profile.capabilities.rebalance
    ? String(input.rebalance || profile.defaults.rebalance || "")
    : "";
  if (rebalance && !profile.options.rebalances?.includes(rebalance))
    throw new Error("Choose a supported rebalance for this model.");
  const model = String(input.modelName || customWorkflow?.defaults?.model || "");
  const loraBase = workflowLoraBase(customWorkflow, model);
  const loras = sanitizeLoras(
    input,
    info,
    { ...profile, loraBase },
    {
      limit: customWorkflow?.loraStack?.max ?? profile.maxLoras,
      adapter: customWorkflow?.loraStack?.adapter,
    },
  );
  // A run with LoRAs moves to the stack's own model, which graphs.ts sends and the item records;
  // otherwise a size and references one card can't hold move to its `-refs` twin where the worker has one.
  const models = listedModels(info, customWorkflow);
  const twin = `${model}-refs`;
  const familyStep = workflowFamilyStep(customWorkflow);
  const dimension = (key: "width" | "height", range: Range) => {
    const value = fallback(key, range);
    return familyStep
      ? snapDimension(clampNumber(input[key], value, range.min, range.max), {
          ...range,
          step: Math.max(familyStep, Number(range.step) || 1),
        })
      : snapInteger(input[key], value, range);
  };
  const width = dimension("width", widthRange);
  const height = dimension("height", heightRange);
  const crowded = !radianceImageFits(model, width, height, referenceAssets.length);
  const modelName =
    (loras.length && customWorkflow.loraStack?.model) ||
    (crowded && models.includes(twin) ? twin : model);
  const frames = kind === "video" ? videoFrames(input.frames, frameRange) : 0;
  let audioGuide;
  if (input.audioGuide != null) {
    if (!profile.capabilities.audioGuide || !radianceSongGuide(stats.radiance, modelName))
      throw new Error("This model does not support a song guide.");
    const { assetId, frame } = input.audioGuide;
    if (typeof assetId !== "string" || !assetId || assetId.length > 2048)
      throw new Error("Choose a video for the song guide.");
    checkGuideFrame(frame, frames);
    audioGuide = { assetId, ...(frame === undefined ? {} : { frame }) };
  }
  const cfg =
    profile.capabilities?.cfg === false
      ? undefined
      : snapNumber(input.cfg, fallback("cfg", cfgRange), cfgRange);
  const negative =
    String(input.negative || "").trim() || filledNegative(prompting(profile), profile, cfg, loras);
  return {
    ...input,
    kind,
    workflow,
    prompt,
    negative: String(input.negative || "").trim() ? String(input.negative) : negative,
    model: String(input.model || ""),
    modelName,
    textEncoder,
    vae,
    clipType: String(input.clipType || ""),
    weightDtype: String(input.weightDtype || "default"),
    width,
    height,
    // A fixed-step profile (capabilities.steps false) keeps its graph's own steps, as with CFG.
    steps:
      profile.capabilities?.steps === false
        ? undefined
        : snapInteger(input.steps, fallback("steps", stepsRange), stepsRange),
    // A profile without CFG (distilled; capabilities.cfg false) keeps its graph's own guidance, so none is taken or recorded.
    cfg,
    denoise: snapNumber(input.denoise, fallback("denoise", denoiseRange), denoiseRange),
    sampler: String(input.sampler || ""),
    scheduler: String(input.scheduler || ""),
    seed: input.seed === 0 ? "0" : String(input.seed || ""),
    count:
      customWorkflow.capabilities?.variations === false
        ? 1
        : snapInteger(input.count, countRange.default, countRange),
    ...(input.variationCount !== undefined
      ? {
          variationCount:
            kind === "image" && customWorkflow.capabilities?.variations !== false
              ? clampInteger(input.variationCount, 1, 1, 8)
              : 1,
        }
      : {}),
    duration: profile.capabilities.duration
      ? snapInteger(input.duration, profile.defaults.duration, profile.constraints.duration)
      : 0,
    resolution,
    rebalance,
    // A model that makes sound (Grok Imagine Video 1.5) can be asked for a silent video.
    ...(profile.capabilities.sound && input.sound === false ? { sound: false } : {}),
    // Radiance's Qwen draws a transparent background where asked.
    ...(profile.capabilities.transparent && input.transparent === true
      ? { transparent: true }
      : {}),
    // The size tier the run's width and height came from (shared/resolution.ts), kept for reuse.
    ...(isResolution(input.resolutionTier) ? { resolutionTier: input.resolutionTier } : {}),
    frames,
    audioGuide,
    fps: snapInteger(input.fps, fpsRange.default, fpsRange),
    referenceAssets,
    autoResizeInputs: input.autoResizeInputs !== false,
    inpaint: sanitizeInpaint(input, available, referenceAssets.length),
    // "reference": the first reference guides the picture but doesn't frame it; the picked size does.
    // A painted mask is an edit of that image, so it keeps the image's framing.
    referenceRole: input.referenceRole === "reference" && !input.inpaint ? "reference" : "edit",
    // 2K draws and a retry after the GPU ran out of memory decode in tiles, where ComfyUI has the node.
    tiledDecode: Boolean(input.tiledDecode) && Boolean(info.VAEDecodeTiled),
    promptPolicy: customWorkflow.promptComposition
      ? {
          policy: customWorkflow.promptComposition.policy,
          version: customWorkflow.promptComposition.version,
        }
      : null,
    loras,
  };
}
