import type { Profile as ProfileView } from "../../frontend/src/types.ts";
import { type LoraBase, loraFamilyId, maxLoras, runBackend } from "../../shared/profiles.ts";
import { snapDimension } from "../../shared/resolution.ts";
import { missingNodes, nodeRange, optionsFor, textRange } from "../comfy/comfy.ts";
import { imageSaves, inpaintNodes } from "../comfy/inpaint.ts";
import {
  loadCustomWorkflows,
  profileBackendLabels,
  usesGrokMedia,
  workflowOnBackend,
  workflowOptionIssues,
} from "../custom-workflows.ts";
import { mediaDefaultProfileKeys } from "../domain/generation-defaults.ts";
import { isObject } from "../domain/values.ts";
import { families } from "../family-catalogue.ts";
import { workflowLoraBase } from "../lora/radiance.ts";
import {
  radianceDualGpuAliases,
  radianceImageLimits,
  radianceImageNode,
  radianceNodeSizeStep,
  radianceSongGuide,
  radianceVideoLimits,
  radianceVideoNode,
} from "../providers/radiance.ts";
import { classifyModel } from "./families.ts";

type Workflow = ReturnType<typeof workflowOnBackend>;
type Family = (typeof families)[string];
type Values = Record<string, unknown>;
type Range = ReturnType<typeof nodeRange>;
type Aspect = [label: string, width: number, height: number];
type Preset = { label: string; value: string; w: number; h: number; default?: boolean };
type Stat = { radiance?: Parameters<typeof radianceSongGuide>[0] };
type ProfileMode = {
  defaults?: Values;
  capabilities?: Record<string, boolean>;
  loraStack?: Workflow["loraStack"];
  prompting?: unknown;
};
type BuiltMode = Omit<ProfileMode, "loraStack"> & {
  loraAdapter?: string | null;
  loraBase?: LoraBase | null;
};
type BuildInput = {
  id: string;
  kind: "image" | "video";
  label: string;
  displayName?: string;
  description?: string;
  model: string;
  baseModel?: string;
  workflow: string;
  family: string;
  defaults: Values;
  aspects: Preset[];
  aspectDefault?: string;
  options?: Record<string, unknown[]>;
  capabilities?: Record<string, boolean>;
  constraints?: Record<string, Range>;
  mediaInputs?: Workflow["mediaInputs"];
  aspectPolicy?: string;
  maxLoras?: number;
  loraAdapter?: string | null;
  loraBase?: LoraBase | null;
  imageModes?: Record<string, ProfileMode>;
  native?: Family["native"];
  editReferences?: boolean;
  keepsCharacters?: boolean;
  recipe?: unknown;
  prompting?: unknown;
  uncensored?: boolean;
  aiDrafted?: boolean;
  backend?: string;
  backendOptions?: BackendOption[];
};
type BackendOption = {
  id: string;
  label: string;
  references: number;
  loras?: boolean;
  ready?: boolean;
  reason?: string;
  profile?: ModelProfile;
};
export type ModelProfile = Omit<
  ProfileView,
  "backendOptions" | "defaults" | "imageModes" | "options" | "recipe"
> & {
  backendOptions?: BackendOption[];
  constraints: Record<string, Range>;
  defaults: Values;
  description: string;
  imageModes?: Record<string, BuiltMode>;
  options: Record<string, unknown[]>;
  prompting?: unknown;
  recipe?: NonNullable<ProfileView["recipe"]> & { adapters: string[] };
};

/** Weight names used by the profile and its individual backend graphs. */
export function profileModelFiles(
  profile: Pick<ModelProfile, "backendOptions" | "baseModel" | "defaults" | "model">,
) {
  return [
    profile,
    ...(profile.backendOptions ?? []).flatMap(({ profile }) => (profile ? [profile] : [])),
  ]
    .flatMap(({ defaults, model, baseModel }) => [defaults?.model, model, baseModel])
    .filter((name): name is string => typeof name === "string" && Boolean(name));
}

function modelBasename(name: unknown = "") {
  return String(name).split(/[\\/]/).pop() || String(name);
}

function detectedDefault(meta: Range = {}, fallback: number) {
  const value = Number(meta.default);
  return Number.isFinite(value) ? value : fallback;
}

function aspectSet(defaults: Values, ratios: Aspect[], ranges: Record<string, Range> = {}) {
  const defaultArea = Math.max(1, Number(defaults.width || 1024) * Number(defaults.height || 1024));
  const seen = new Set();
  return ratios
    .map(([label, ratioW, ratioH]) => {
      const scale = Math.sqrt(defaultArea / Math.max(1, ratioW * ratioH));
      const w = snapDimension(ratioW * scale, { step: 1, ...ranges.width });
      const h = snapDimension(ratioH * scale, { step: 1, ...ranges.height });
      const value = `${w}x${h}`;
      if (seen.has(value)) return null;
      seen.add(value);
      return { label, value, w, h, default: w === defaults.width && h === defaults.height };
    })
    .filter((value) => value !== null);
}

function customAspectSet(
  defaults: Values,
  ratios: unknown[] = [],
  ranges: Record<string, Range> = {},
) {
  if (!Array.isArray(ratios) || !ratios.length)
    return aspectSet(
      defaults,
      [
        ["1:1", 1, 1],
        ["16:9", 16, 9],
        ["9:16", 9, 16],
        ["4:3", 4, 3],
        ["3:4", 3, 4],
      ],
      ranges,
    );
  return aspectSet(
    defaults,
    ratios.map((item): Aspect => {
      if (Array.isArray(item)) return item as Aspect;
      const ratio = item as { label?: string; value?: string; w?: unknown; h?: unknown };
      return [ratio.label || ratio.value || "Custom", Number(ratio.w || 1), Number(ratio.h || 1)];
    }),
    ranges,
  );
}

export function buildProfile({
  id,
  kind,
  label,
  displayName,
  description,
  model,
  baseModel,
  workflow,
  family,
  defaults,
  aspects,
  aspectDefault = "",
  options = {},
  capabilities = {},
  constraints = {},
  mediaInputs = [],
  aspectPolicy = "manual",
  maxLoras: loras = maxLoras,
  loraAdapter,
  loraBase,
  imageModes: modes = {},
  native = {},
  editReferences = false,
  keepsCharacters = false,
  recipe: rawRecipe,
  prompting,
  uncensored = false,
  aiDrafted = false,
  backend = "",
  backendOptions = [],
}: BuildInput): ModelProfile {
  const profileLoraAdapter = modes.generate ? modes.generate.loraStack?.adapter : loraAdapter;
  const profileLoraBase = modes.generate ? workflowLoraBase(modes.generate) : loraBase;
  // A mode overrides only these: a mode's own id, media slots or graph must never replace the profile's.
  const imageModes: Record<string, BuiltMode> = Object.fromEntries(
    Object.entries(modes).map(([name, mode]) => {
      const adapter = mode.loraStack?.adapter;
      const base = name === "generate" ? profileLoraBase : workflowLoraBase(mode);
      return [
        name,
        {
          capabilities: mode.capabilities,
          defaults: mode.defaults,
          ...(adapter || profileLoraAdapter ? { loraAdapter: adapter ?? null } : {}),
          ...(base || profileLoraBase ? { loraBase: base ?? null } : {}),
          ...(mode.prompting ? { prompting: mode.prompting } : {}),
        },
      ];
    }),
  );
  const recipe = isObject(rawRecipe) ? rawRecipe : null;
  const profile: ModelProfile = {
    id,
    kind,
    label,
    // A combined profile: the backend it runs on now and each one it can run on, with whether it is ready.
    ...(backend ? { backend, backendOptions } : {}),
    ...(uncensored === true ? { uncensored: true } : {}),
    // Drafted by the assistant and not yet reviewed: administrators only (account-policy.ts).
    ...(aiDrafted === true ? { aiDrafted: true } : {}),
    displayName: displayName || label,
    description: description || modelBasename(model),
    ...((imageModes.generate?.prompting ?? prompting)
      ? { prompting: structuredClone(imageModes.generate?.prompting ?? prompting) }
      : {}),
    model,
    // The weights file it runs, so switching workflows on the same file can keep its LoRAs.
    baseModel: baseModel ?? modelBasename(model),
    workflow,
    family,
    loraAdapter: profileLoraAdapter,
    loraBase: profileLoraBase,
    ...(recipe &&
    typeof recipe.modelLabel === "string" &&
    typeof recipe.label === "string" &&
    typeof recipe.conditioning === "string"
      ? {
          recipe: {
            modelLabel: recipe.modelLabel,
            label: recipe.label,
            conditioning: recipe.conditioning,
            adapters: Array.isArray(recipe.adapters)
              ? recipe.adapters.filter((name) => typeof name === "string")
              : [],
          },
        }
      : {}),
    defaults: { ...defaults, ...imageModes.generate?.defaults },
    aspectPresets: aspects,
    // A preset the family starts on where its own size is not square (MiniMax H3's 16:9).
    ...(aspectDefault ? { aspectDefault } : null),
    options,
    constraints,
    ...(Object.keys(imageModes).length ? { imageModes } : {}),
    mediaInputs,
    aspectPolicy:
      aspectPolicy === "fixed" || aspectPolicy === "reference" ? aspectPolicy : "manual",
    // Whether the model draws 2K/4K itself, per size: "yes" or "maybe" (family catalogue); {} for anything else.
    native:
      kind === "image"
        ? Object.fromEntries(
            Object.entries(native || {}).filter(
              ([size, level]) => ["2k", "4k"].includes(size) && ["yes", "maybe"].includes(level),
            ),
          )
        : {},
    // The family edits with its references; elsewhere a reference is an img2img start image.
    ...(editReferences === true ? { editReferences: true } : {}),
    // Characters go to it first: it keeps a face across new scenes (family catalogue).
    ...(editReferences === true && keepsCharacters === true ? { keepsCharacters: true } : {}),
    capabilities: {
      prompt: true,
      negativePrompt: kind === "image",
      steps: true,
      seed: true,
      cfg: true,
      sampler: true,
      scheduler: true,
      variations: kind === "image",
      frames: kind === "video",
      fps: kind === "video",
      textEncoder: false,
      vae: false,
      clipType: false,
      weightDtype: false,
      startImage: false,
      denoise: false,
      ...capabilities,
      ...imageModes.generate?.capabilities,
    },
  };
  // How many LoRAs the workflow's loader accepts (rgthree stacks take 4).
  if (profile.loraBase?.accepts === false) {
    profile.capabilities.lora = false;
    if (
      imageModes.reference?.capabilities?.lora !== true ||
      imageModes.reference.loraBase?.accepts === false
    )
      profile.options = { ...profile.options, loras: [] };
  }
  for (const mode of Object.values(imageModes))
    if (mode.loraBase?.accepts === false) mode.capabilities = { ...mode.capabilities, lora: false };
  if (profile.capabilities.lora !== false)
    profile.maxLoras = Math.max(1, Math.min(maxLoras, Number(loras) || maxLoras));

  return profile;
}

/**
 * The size step an imported workflow's model needs. A latent node may accept any
 * multiple of 8 while the model itself needs 16 or 32 (Qwen Image 2.1): an
 * off-step size is silently cut by ComfyUI and can come out mangled. Radiance's own
 * model grids apply even before its worker's node list arrives.
 */
export function workflowFamilyStep(workflow: FamilyWorkflow) {
  const radianceSteps = [workflow, ...Object.values(workflow.imageModes || {})].flatMap((mode) =>
    Object.values(mode.graph || {}).map((node) =>
      radianceNodeSizeStep(node?.class_type, node?.inputs?.model),
    ),
  );
  return Math.max(workflowFamilyValue(workflow, "sizeStep") || 0, ...radianceSteps);
}

type FamilyWorkflow = {
  family?: string;
  graph?: Record<string | number, { class_type?: string; inputs?: Values }>;
  imageModes?: Record<
    string,
    { graph?: Record<string | number, { class_type?: string; inputs?: Values }> }
  >;
};

/** A family catalogue value for an imported workflow: its declared family's, else its model file's family's. */
export function workflowFamilyValue<Key extends keyof Family>(
  workflow: FamilyWorkflow,
  key: Key,
): Family[Key] | undefined {
  const own = families[workflow.family || ""]?.[key];
  if (own) return own;
  for (const node of Object.values(workflow.graph || {})) {
    for (const [input, source] of [
      ["unet_name", "unet"],
      ["ckpt_name", "checkpoint"],
    ]) {
      const name = node?.inputs?.[input];
      if (typeof name !== "string" || !name) continue;
      try {
        const value = families[classifyModel(source, name)?.family]?.[key];
        if (value) return value;
      } catch {
        /* unknown file: no family value */
      }
    }
  }
  return undefined;
}

/** A width or height range on the stricter of the node's and the model family's steps. */
export function sizedRange(range: Range, familyStep: number) {
  const step = Math.max(Number(range.step) || 1, familyStep || 0);
  if (!familyStep && step === range.step) return range;
  return {
    ...range,
    step,
    ...(range.default ? { default: snapDimension(Number(range.default), { ...range, step }) } : {}),
    ...(range.min ? { min: Math.max(step, Math.ceil(range.min / step) * step) } : {}),
    ...(range.max ? { max: Math.floor(range.max / step) * step } : {}),
  };
}

/** A combined profile's listing exposes the LoRAs of the backend its LoRA runs use. */
export function profileWithBackendOptions(profile: ModelProfile, backendOptions: BackendOption[]) {
  const id = runBackend(backendOptions, profile.backend || "", false, true);
  const loraRun = backendOptions.find((option) => option.id === id)?.profile;
  const loraFields =
    id !== profile.backend && loraRun
      ? {
          capabilities: { ...profile.capabilities, lora: loraRun.capabilities.lora },
          options: { ...profile.options, loras: loraRun.options.loras },
          maxLoras: loraRun.maxLoras,
          loraAdapter: loraRun.loraAdapter,
          loraBase: loraRun.loraBase,
        }
      : {};
  return { ...profile, ...loraFields, backendOptions };
}

/**
 * `profileBackends` (`{"custom:<id>": backend}`) builds those combined profiles on another of their
 * backends, as a run that asked for it validates against.
 * The merged catalogue needs a combined profile's observations even when all its options fail.
 */
export function inferModels(
  info: Values,
  stats: Stat = {},
  {
    configuredOnly = false,
    includeUnavailableBackends = false,
    loras = optionsFor<string>(info, "LoraLoader", "lora_name"),
    profileBackends = {},
    workflows,
  }: {
    configuredOnly?: boolean;
    includeUnavailableBackends?: boolean;
    loras?: string[];
    profileBackends?: Partial<Record<string, string>>;
    workflows?: ReturnType<typeof loadCustomWorkflows>;
  } = {},
) {
  const missingCoreImageNodes = missingNodes(info, [
    "KSampler",
    "CLIPTextEncode",
    "VAEDecode",
    "SaveImage",
  ]);
  // A Radiance worker runs only Radiance nodes (providers/radiance.ts).
  const missingCore = !configuredOnly && missingCoreImageNodes.length && !info?.[radianceImageNode];
  const incomplete = missingCore
    ? emptyModelResult({
        reason: `ComfyUI is missing required image nodes: ${missingCoreImageNodes.join(", ")}`,
      })
    : null;
  if (incomplete && !includeUnavailableBackends) return incomplete;
  const clips = optionsFor<string>(info, "CLIPLoader", "clip_name");
  const clipTypes = optionsFor<string>(info, "CLIPLoader", "type");
  const vaes = optionsFor<string>(info, "VAELoader", "vae_name");
  const samplers = optionsFor<string>(info, "KSampler", "sampler_name");
  const schedulers = optionsFor<string>(info, "KSampler", "scheduler");
  const weightDtypes = optionsFor<string>(info, "UNETLoader", "weight_dtype");
  const textMeta = textRange(info, "CLIPTextEncode", "text");
  const samplerRange = {
    steps: nodeRange(info, "KSampler", "steps", { default: 20, min: 1, max: 10000, step: 1 }),
    cfg: nodeRange(info, "KSampler", "cfg", { default: 8, min: 0, max: 100, step: 0.1 }),
    denoise: nodeRange(info, "KSampler", "denoise", { default: 1, min: 0, max: 1, step: 0.01 }),
  };
  const profiles: ModelProfile[] = [];

  // Why a workflow can't run on this worker, in words; "" when it can.
  const unready = (workflow: Workflow) => {
    const missing = missingNodes(info, workflow.requiredNodes);
    return missing.length
      ? `missing ${missing.join(", ")} on this worker`
      : workflowOptionIssues(workflow, info).join(" ") || incomplete?.reason || "";
  };
  const failedRadiance = new Set(
    (stats.radiance || []).filter(({ state }) => state === "failed").map(({ id }) => id),
  );
  const profileForWorkflow = (workflow: Workflow) => {
    const defaults = workflow.defaults || {};
    const controls = workflow.controls || {};
    const familyStep = workflowFamilyStep(workflow);
    // A profile may size only its generate mode; without a size control the family step still holds.
    const sizeRange = (key: "width" | "height"): Range => {
      const mode = controls[key] ? workflow : workflow.imageModes?.generate;
      const control = mode?.controls?.[key];
      if (!control) return familyStep ? { step: familyStep } : {};
      return sizedRange(
        nodeRange(info, mode?.graph?.[control.node]?.class_type, control.input, {
          default: Number(defaults[key] || 1024),
          min: 16,
          max: 16384,
          step: 8,
        }),
        familyStep,
      );
    };
    const widthRange = sizeRange("width");
    const heightRange = sizeRange("height");
    const nodes = Object.values(workflow.graph || {});
    const radianceStill = nodes.find((node) => node.class_type === radianceImageNode);
    const radianceImage = Boolean(radianceStill);
    const radianceVideo = nodes.find((node) => node.class_type === radianceVideoNode);
    const radianceModel = radianceStill || radianceVideo;
    // Radiance's Qwen-Image 2.1 family (Noct included) repaints a mask and draws transparency itself.
    const radianceQwen = radianceImage && loraFamilyId(workflow.family) === "qwen_image_21";
    // FLUX.3 [klein] repaints a mask on Radiance too, where its profile permits.
    const radianceInpaint =
      radianceQwen || (radianceImage && loraFamilyId(workflow.family) === "flux3");
    const reference = workflow.imageModes?.reference ?? workflow;
    // A mask needs a reference and, on ComfyUI, an image and the nodes that stitch it back.
    const inpaint =
      workflow.kind === "image" &&
      workflow.capabilities.inpaint !== false &&
      reference.capabilities.inpaint !== false &&
      Boolean(reference.mediaInputs?.length || reference.controls?.startImage) &&
      (radianceImage
        ? radianceInpaint
        : imageSaves(reference.graph).length > 0 &&
          (configuredOnly || !missingNodes(info, inpaintNodes).length));
    if (radianceImage) {
      // A model whose worker lists its two-GPU `-refs` twin takes the twin's sizes.
      const model = String(defaults.model || "");
      const models = controls.model
        ? optionsFor(info, workflow.graph?.[controls.model.node]?.class_type, controls.model.input)
        : [];
      const { maxSide } = radianceImageLimits(
        models.includes(`${model}-refs`) ? `${model}-refs` : model,
      );
      widthRange.max = Math.min(widthRange.max ?? maxSide, maxSide);
      heightRange.max = Math.min(heightRange.max ?? maxSide, maxSide);
    }
    const countRange = controls.count
      ? nodeRange(info, workflow.graph?.[controls.count.node]?.class_type, controls.count.input, {
          default: Number(defaults.count || 1),
          min: 1,
          max: 4096,
          step: 1,
        })
      : {};
    const frameRange = controls.frames
      ? nodeRange(info, workflow.graph?.[controls.frames.node]?.class_type, controls.frames.input, {
          default: Number(defaults.frames || 33),
          min: 1,
          max: 16384,
          step: 1,
        })
      : {};
    const fpsRange = controls.fps
      ? nodeRange(info, workflow.graph?.[controls.fps.node]?.class_type, controls.fps.input, {
          default: Number(defaults.fps || 16),
          min: 1,
          max: 120,
          step: 1,
        })
      : {};
    const durationRange = controls.duration
      ? nodeRange(
          info,
          workflow.graph?.[controls.duration.node]?.class_type,
          controls.duration.input,
          { default: Number(defaults.duration || 6), min: 1, max: 15, step: 1 },
        )
      : {};
    const resolutions =
      controls.resolution && Array.isArray(workflow.options?.resolutions)
        ? workflow.options.resolutions.filter((value) => typeof value === "string" && value)
        : [];
    const rebalances = controls.rebalance
      ? optionsFor(
          info,
          workflow.graph?.[controls.rebalance.node]?.class_type,
          controls.rebalance.input,
        )
      : [];
    const dimensions = { width: widthRange, height: heightRange };
    const dimensionDefaults = (source: Values) =>
      Object.fromEntries(
        Object.entries(dimensions)
          .filter(([key]) => Number(source[key]))
          .map(([key, range]) => [key, snapDimension(Number(source[key]), { step: 1, ...range })]),
      );
    const defaultDimensions = dimensionDefaults(defaults);
    for (const [key, range] of Object.entries(dimensions)) {
      if (defaultDimensions[key]) range.default = defaultDimensions[key];
    }
    if (Number(defaults.count)) countRange.default = Number(defaults.count);
    if (Number(defaults.frames)) frameRange.default = Number(defaults.frames);
    if (Number(defaults.fps)) fpsRange.default = Number(defaults.fps);
    if (Number(defaults.duration)) durationRange.default = Number(defaults.duration);
    if (loraFamilyId(workflow.family) === "minimax_h3") {
      // H3 renders 124 to 362 frames on a 17n + 5 grid; a node that declares less (Radiance: 345) wins.
      Object.assign(frameRange, {
        default: Number(defaults.frames || 124),
        min: Math.max(124, Number(frameRange.min) || 0),
        max: Math.min(
          362,
          Number(frameRange.max) || 362,
          radianceVideo ? radianceVideoLimits(String(defaults.model || "")).frames.max : 362,
        ),
        step: 17,
        offset: 5,
      });
      Object.assign(fpsRange, { default: 24, min: 24, max: 24, step: 1 });
    }
    if (loraFamilyId(workflow.family) === "ltx2" && radianceVideo) {
      Object.assign(frameRange, {
        ...radianceVideoLimits(String(defaults.model || "")).frames,
        default: Number(defaults.frames || 121),
      });
      Object.assign(fpsRange, { default: 24, min: 24, max: 24, step: 1 });
    }
    const profile = buildProfile({
      id: workflow.profileId,
      kind: workflow.kind,
      label: workflow.name,
      displayName: workflow.name,
      description: workflow.description,
      prompting: workflow.prompting,
      model: workflow.profileId,
      baseModel: modelBasename(defaults.model || ""),
      workflow: workflow.profileId,
      family: workflow.family,
      uncensored: workflow.uncensored,
      aiDrafted: workflow.aiDrafted,
      recipe: workflow.recipe,
      defaults: {
        count: detectedDefault(countRange, Number(defaults.count || 1)),
        width: detectedDefault(widthRange, Number(defaults.width || 1024)),
        height: detectedDefault(heightRange, Number(defaults.height || 1024)),
        steps: Number(
          defaults.steps ||
            detectedDefault(samplerRange.steps, workflow.kind === "video" ? 12 : 20),
        ),
        cfg: Number(
          defaults.cfg || detectedDefault(samplerRange.cfg, workflow.kind === "video" ? 5 : 7),
        ),
        sampler: defaults.sampler || samplers[0] || "",
        scheduler: defaults.scheduler || schedulers[0] || "",
        textEncoder: defaults.textEncoder || "",
        vae: defaults.vae || "",
        clipType: defaults.clipType || "",
        weightDtype: defaults.weightDtype || "default",
        frames: detectedDefault(frameRange, Number(defaults.frames || 33)),
        fps: detectedDefault(fpsRange, Number(defaults.fps || 16)),
        duration: detectedDefault(durationRange, Number(defaults.duration || 6)),
        resolution: resolutions.includes(defaults.resolution)
          ? defaults.resolution
          : resolutions[0] || "",
        rebalance: rebalances.includes(defaults.rebalance)
          ? defaults.rebalance
          : rebalances[0] || "",
        denoise: Number(defaults.denoise || 1),
      },
      aspects: customAspectSet(
        {
          width: detectedDefault(widthRange, Number(defaults.width || 1024)),
          height: detectedDefault(heightRange, Number(defaults.height || 1024)),
        },
        workflow.aspectRatios,
        dimensions,
      ),
      aspectDefault: families[loraFamilyId(workflow.family)]?.aspectDefault || "",
      // Whether the model family draws 2K/4K itself, so MCP's size applies to imported workflows too.
      native: workflowFamilyValue(workflow, "native"),
      // Whether the family edits with its references, rather than starting from one (img2img).
      editReferences: Boolean(workflowFamilyValue(workflow, "references")),
      keepsCharacters: Boolean(workflowFamilyValue(workflow, "keepsCharacters")),
      options: {
        textEncoders: clips,
        vaes,
        clipTypes,
        weightDtypes,
        samplers,
        schedulers,
        rebalances,
        resolutions,
        loras: workflow.capabilities.lora ? loras : [],
      },
      constraints: {
        prompt: textMeta,
        negative: textMeta,
        width: widthRange,
        height: heightRange,
        count: countRange,
        frames: frameRange,
        fps: fpsRange,
        duration: durationRange,
        ...samplerRange,
      },
      imageModes: Object.fromEntries(
        Object.entries(workflow.imageModes || {}).map(([mode, variant]) => {
          const { width, height, ...defaults } = variant.defaults;
          return [
            mode,
            {
              ...variant,
              ...(mode === "reference" && workflow.kind === "image"
                ? {
                    capabilities: {
                      ...variant.capabilities,
                      inpaint,
                      inpaintStitch: !radianceImage,
                    },
                  }
                : {}),
              defaults: { ...defaults, ...dimensionDefaults({ width, height }) },
            },
          ];
        }),
      ),
      capabilities: {
        ...workflow.capabilities,
        inpaint,
        // Mask strength and edge softness shape ComfyUI's stitch; Radiance repaints the mask exactly.
        inpaintStitch: !radianceImage,
        transparent: radianceQwen,
        audioGuide:
          Boolean(radianceVideo) &&
          radianceSongGuide(
            stats.radiance,
            String(defaults.model || radianceVideo?.inputs.model || ""),
          ),
      },
      mediaInputs: workflow.mediaInputs || [],
      aspectPolicy: workflow.aspectPolicy,
      maxLoras: workflow.loraStack?.max,
      loraAdapter: workflow.loraStack?.adapter,
      loraBase: workflowLoraBase(workflow),
      backend: workflow.backend,
    });
    if (radianceImage && controls.model) {
      const aliases = radianceDualGpuAliases(String(defaults.model || ""), stats.radiance);
      if (aliases.length) profile.modelAliases = aliases;
    }
    if (
      !configuredOnly &&
      radianceModel &&
      failedRadiance.has(String(defaults.model || radianceModel.inputs?.model || ""))
    )
      profile.failing = true;
    const reason = configuredOnly ? "" : unready(workflow);
    if (reason)
      Object.assign(profile, {
        ready: false,
        readyReason: `${profileBackendLabels[workflow.backend || ""] || workflow.backend} isn't ready: ${reason}`,
      });
    return profile;
  };

  for (const listed of workflows ?? loadCustomWorkflows()) {
    if (usesGrokMedia(listed)) continue;
    if (incomplete && !listed.backendIds?.length) continue;
    const variants = new Map(
      (listed.backendIds || []).map((id) => [
        id,
        profileForWorkflow(workflowOnBackend(listed, id)),
      ]),
    );
    const workflow = workflowOnBackend(listed, profileBackends[listed.profileId]);
    const profile = variants.get(workflow.backend || "") || profileForWorkflow(workflow);
    const backendOptions = [...variants].map(([id, own]) => {
      const workflow = workflowOnBackend(listed, id);
      const reason = configuredOnly ? "" : unready(workflow);
      return {
        id,
        label: profileBackendLabels[id] || id,
        references: own.mediaInputs?.length || 0,
        ...(workflow.loraStack && own.loraBase?.accepts ? { loras: true } : {}),
        ...(configuredOnly ? {} : { ready: own.ready !== false }),
        ...(reason ? { reason } : {}),
        profile: own,
      };
    });
    // Keep the chosen backend explicit; its alternatives carry their own controls and limits.
    if (
      profile.ready === false &&
      !(includeUnavailableBackends && backendOptions.length) &&
      !backendOptions.some((option) => option.ready)
    )
      continue;
    profiles.push(profile.backend ? profileWithBackendOptions(profile, backendOptions) : profile);
  }

  const imageProfiles = profiles.filter((profile) => profile.kind === "image");
  const videoProfiles = profiles.filter((profile) => profile.kind === "video");
  // A ready model is the better first pick than one still waiting on files.
  const firstReady = (list: ModelProfile[], setting?: string) =>
    (
      list.find((profile) => profile.id === setting && profile.ready !== false) ||
      list.find((profile) => profile.ready !== false) ||
      list[0]
    )?.id || "";
  return {
    ...incomplete,
    profiles,
    textEncoders: clips,
    vaes,
    clipTypes,
    weightDtypes,
    samplers,
    schedulers,
    loras,
    defaults: {
      editModel: imageProfiles.some(
        (profile) => profile.id === process.env[mediaDefaultProfileKeys.edit],
      )
        ? process.env[mediaDefaultProfileKeys.edit]
        : "",
      imageModel: firstReady(imageProfiles, process.env[mediaDefaultProfileKeys.image]),
      videoModel: firstReady(videoProfiles, process.env[mediaDefaultProfileKeys.video]),
    },
    capabilities: {
      image: imageProfiles.length > 0,
      video: videoProfiles.length > 0,
      startImage: profiles.some((profile) => profile.capabilities.startImage),
    },
  };
}

/** No ComfyUI to ask: nothing to offer, and say why instead of blaming missing nodes. */
export function offlineModelResult() {
  return { ...inferModels({}, {}), reason: "Can't reach ComfyUI." };
}

function emptyModelResult(extra: { reason?: string } = {}) {
  return {
    imageModels: [],
    videoModels: [],
    profiles: [],
    unsupportedModels: [],
    textEncoders: [],
    vaes: [],
    clipTypes: [],
    weightDtypes: [],
    loras: [],
    samplers: [],
    schedulers: [],
    defaults: { editModel: "", imageModel: "", videoModel: "" },
    capabilities: { image: false, video: false, startImage: false },
    ...extra,
  };
}
