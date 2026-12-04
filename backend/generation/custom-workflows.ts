import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  guidingRoles,
  maxLoras,
  profileBackendLabels,
  sharedProfileFields,
  slotMedia,
} from "../../shared/profiles.ts";
import type { GenerationInput } from "../../shared/queue.ts";
import { maxImageCount } from "../../shared/resolution.ts";
import { chainReferenceSlots } from "../domain/reference-chains.ts";
import { isObject } from "../domain/values.ts";
import { type Graph, type NodeId, resolveImageMode } from "../domain/workflow-modes.ts";
import { dataDir } from "../persistence/data-dir.ts";
import { writeJsonFile } from "../persistence/json-store.ts";
import {
  isFastH3,
  isRadianceNode,
  radianceImageBatchSize,
  radianceImageNode,
} from "../providers/radiance.ts";

export { profileBackendLabels, sharedProfileFields };

export const userWorkflowsDir = path.join(dataDir, "workflows");

type StoredGraph = Record<NodeId, Graph[NodeId] & { _meta?: { title?: unknown } }>;
type Control = { node: NodeId; input: string };
type Controls = Partial<Record<string, Control>>;
type Strength = Partial<Control> & {
  default?: unknown;
  min?: unknown;
  max?: unknown;
  step?: unknown;
};
type MediaInput = {
  kind?: string;
  id?: string;
  label?: string;
  role?: string;
  required?: boolean;
  min?: unknown;
  max?: unknown;
  control?: Partial<Control> | null;
  strength?: Strength;
  follows?: string;
};
type StudioMeta = Record<string, unknown> & {
  id?: string;
  name?: string;
  description?: string;
  kind?: string;
  family?: string;
  uncensored?: boolean;
  backend?: string;
  backends?: Record<string, StudioMeta & { graph?: StoredGraph }>;
  controls?: Controls;
  loraStack?: {
    adapter?: string;
    node?: NodeId;
    max?: number;
    maxRank?: number;
    model?: string;
    loras?: { name: string; strength?: number; enabled?: boolean }[];
  };
  mediaInputs?: MediaInput[];
  imageModes?: Record<string, StudioMeta & { graph?: StoredGraph }>;
  promptComposition?: { prefix?: string; suffix?: string; policy?: string; version?: number };
  prompting?: Record<string, unknown>;
  capabilities?: Record<string, boolean>;
  defaults?: Record<string, unknown>;
  options?: Record<string, unknown>;
  requiredNodes?: string[];
  aspectRatios?: unknown[];
  aspects?: unknown[];
};
export type StudioDocument = Record<string, unknown> & { studio?: StudioMeta; graph?: StoredGraph };
type WorkflowMetadata = {
  id: string;
  profileId: string;
  name: string;
  description: string;
  kind: "image" | "video";
  family: string;
  uncensored?: true;
  recipe?: unknown;
  graph: StoredGraph;
  backend?: string;
  backendIds?: string[];
  controls: Controls;
  batchSize: number;
  options: Record<string, unknown>;
  loraStack: ReturnType<typeof loraStackConfig>;
  imageModes: Record<string, WorkflowMetadata>;
  mediaInputs: ReturnType<typeof mediaInputsConfig>;
  metadataWarnings: string[];
  promptComposition: ReturnType<typeof promptCompositionConfig>;
  requiredNodes: string[];
  defaults: Record<string, unknown>;
  aspectRatios: unknown[];
  aspectPolicy: "reference" | "manual";
  capabilities: Record<string, boolean>;
  prompting?: Record<string, unknown>;
  path: string;
};
type CheckedWorkflow = WorkflowMetadata & { raw: StudioDocument; source: string; aiDrafted?: true };
export type WorkflowRecord = Pick<
  WorkflowMetadata,
  | "id"
  | "profileId"
  | "name"
  | "description"
  | "kind"
  | "family"
  | "graph"
  | "controls"
  | "requiredNodes"
  | "defaults"
  | "capabilities"
  | "path"
> &
  Partial<CheckedWorkflow> & { source: string; parseError?: string };

function safeId(value: unknown = "") {
  return (
    String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || `workflow-${crypto.randomUUID()}`
  );
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function workflowMeta(raw: StudioDocument = {}): StudioMeta {
  return raw?.studio || {};
}

function loraStackConfig(meta: StudioMeta = {}) {
  const stack = meta.loraStack;
  const adapter = stack?.adapter;
  if (
    !stack ||
    !adapter ||
    !["rgthree-power-v1", "rgthree-stack-v1", "radiance-tags-v1"].includes(adapter) ||
    !stack.node
  )
    return null;
  return {
    adapter,
    node: String(stack.node),
    max: Math.max(
      1,
      Math.min(maxLoras, Number(stack.max) || (adapter === "rgthree-power-v1" ? maxLoras : 4)),
    ),
    // Radiance's IQ8R models take no adapters: a run with LoRAs uses this (bf16) model instead,
    // with `loras` (such as the speed LoRA the default model has baked in) ahead of the run's.
    ...(adapter === "radiance-tags-v1" && stack.model
      ? { model: String(stack.model), loras: stack.loras || [] }
      : {}),
    ...(adapter === "radiance-tags-v1" &&
    typeof stack.maxRank === "number" &&
    Number.isSafeInteger(stack.maxRank) &&
    stack.maxRank > 0
      ? { maxRank: stack.maxRank }
      : {}),
  };
}

/**
 * A guiding slot's strength input and its range: declared bounds, else 0 to 2 (as LoRAs), widened
 * to the graph's saved value, which is also the default.
 */
function strengthConfig(strength?: Strength, graph: StoredGraph = {}) {
  if (!strength?.node || !strength?.input) return null;
  const node = String(strength.node);
  const input = String(strength.input);
  const number = (value: unknown) =>
    value !== "" && value !== null && Number.isFinite(Number(value)) ? Number(value) : undefined;
  const saved = number(graph[node]?.inputs?.[input]);
  const fallback = number(strength.default) ?? saved ?? 1;
  return {
    node,
    input,
    min: number(strength.min) ?? Math.min(0, fallback),
    max: number(strength.max) ?? Math.max(2, fallback),
    step: number(strength.step) ?? 0.05,
    default: fallback,
  };
}

function mediaInputsConfig(
  meta: StudioMeta = {},
  controls: Controls = {},
  graph: StoredGraph = {},
) {
  const raw = Array.isArray(meta.mediaInputs) ? meta.mediaInputs : [];
  const normalized = raw
    .map((item, index) => {
      const kind = slotMedia(item);
      const role = item?.role;
      const guiding = role && Object.hasOwn(guidingRoles, role);
      // Only a guiding picture slot takes a strength.
      const strength = kind === "image" && guiding ? strengthConfig(item.strength, graph) : null;
      return {
        id: safeId(item?.id || `reference-${index + 1}`),
        kind,
        label: String(
          item?.label ||
            (kind === "video" ? "Video" : kind === "audio" ? "Audio" : "") ||
            (guiding && guidingRoles[role]) ||
            (index ? `Reference ${index + 1}` : "Reference image"),
        ),
        required: Boolean(item?.required),
        min: Math.max(0, Number(item?.min ?? (item?.required ? 1 : 0)) || 0),
        // Each mapping writes one filename; several references need separate graph inputs.
        max: 1,
        control:
          item?.control?.node && item?.control?.input
            ? { node: String(item.control.node), input: String(item.control.input) }
            : null,
        ...(kind === "image" &&
        role &&
        ["start", "end", "reference", ...Object.keys(guidingRoles)].includes(role)
          ? { role }
          : {}),
        ...(item?.follows ? { follows: safeId(item.follows) } : {}),
        ...(strength ? { strength } : {}),
      };
    })
    // Clips go to Radiance as files of their own, with no graph input to fill.
    .filter((item) => item.control || item.kind !== "image");
  chainReferenceSlots(normalized);
  if (!normalized.length && controls.startImage?.node && controls.startImage?.input) {
    normalized.push({
      id: "reference",
      kind: "image",
      label: "Reference image",
      required: Boolean(meta.capabilities?.startImageRequired),
      min: meta.capabilities?.startImageRequired ? 1 : 0,
      max: 1,
      control: { node: String(controls.startImage.node), input: String(controls.startImage.input) },
    });
  }
  return normalized;
}

function promptCompositionConfig(meta: StudioMeta = {}) {
  const value = meta.promptComposition;
  if (!value || typeof value !== "object") return null;
  return {
    prefix: String(value.prefix || "").slice(0, 1000),
    suffix: String(value.suffix || "").slice(0, 8000),
    policy: String(value.policy || "custom").slice(0, 120),
    version: Math.max(1, Number(value.version || 1)),
  };
}

export function graphFromJson(raw?: StudioDocument | null): StoredGraph {
  if (raw?.graph && typeof raw.graph === "object") return raw.graph;
  const copy = { ...raw };
  delete copy.studio;
  delete copy.metadata;
  return copy as StoredGraph;
}

export function isStudioProfile(raw: unknown): raw is StudioDocument & { studio: StudioMeta } {
  return (
    isObject(raw) &&
    isObject(raw.studio) &&
    (isObject(raw.graph) ||
      backendIdsOf(raw).length > 0 ||
      Object.values(raw).some((node) => isObject(node) && node.class_type))
  );
}

/** A combined profile's backend IDs, in file order. */
export const backendIdsOf = (raw?: StudioDocument | null) =>
  isObject(raw?.studio?.backends) ? Object.keys(raw.studio.backends) : [];

/**
 * The single-graph profile a combined one runs on `requested` (else its `backend`, else its first):
 * the shared fields with that backend's block over them. A profile with one graph is returned as is.
 */
export function profileOnBackend(raw: StudioDocument, requested = "") {
  const ids = backendIdsOf(raw);
  if (!ids.length) return { raw, backend: "", backendIds: [] };
  const { backends, backend: chosen, ...shared } = raw.studio!;
  const backend = ids.includes(requested)
    ? requested
    : chosen !== undefined && ids.includes(chosen)
      ? chosen
      : ids[0];
  const selected = backends?.[backend];
  const { graph, ...own } = isObject(selected) ? selected : {};
  const studio = { ...shared, ...own };
  // A backend's own prompting fields go over the shared ones, as a profile's go over its guide.
  if (isObject(shared.prompting) && isObject(own.prompting))
    studio.prompting = { ...shared.prompting, ...own.prompting };
  return { raw: { graph: graph || {}, studio }, backend, backendIds: ids };
}

/** A workflow record (metadataFromJson) on another of its backends; the record itself when it already runs there or has one graph. */
export function workflowOnBackend(workflow: CheckedWorkflow, backend?: string) {
  if (
    backend === undefined ||
    !workflow?.backendIds?.includes(backend) ||
    workflow.backend === backend ||
    !workflow.raw
  )
    return workflow;
  const { raw, path: file, source, aiDrafted } = workflow;
  return {
    ...metadataFromJson(raw, file, { backend }),
    source,
    raw,
    ...(aiDrafted ? { aiDrafted } : {}),
  };
}

export function metadataFromJson(
  raw: StudioDocument,
  file?: string,
  { backend: requested = "" } = {},
): WorkflowMetadata {
  if (backendIdsOf(raw).length) {
    const { raw: single, backend, backendIds } = profileOnBackend(raw, requested);
    return { ...metadataFromJson(single, file), backend, backendIds };
  }
  const meta = workflowMeta(raw);
  const id = safeId(meta.id || path.basename(file || "", path.extname(file || "")));
  const savedGraph = graphFromJson(raw);
  const provider = Object.entries(savedGraph).find(
    ([, node]) => node?.class_type === radianceImageNode,
  );
  const batchSize = provider
    ? radianceImageBatchSize(provider[1].inputs?.model, meta.family)
    : maxImageCount;
  const graph =
    provider && batchSize === 1
      ? {
          ...savedGraph,
          [provider[0]]: { ...provider[1], inputs: { ...provider[1].inputs, count: 1 } },
        }
      : savedGraph;
  const controls = { ...meta.controls };
  const countControl = controls.count;
  if (batchSize === 1) delete controls.count;
  const mediaInputs = mediaInputsConfig(meta, controls, graph);
  const promptComposition = promptCompositionConfig(meta);
  const graphDefault = (key: string) => {
    const mapping = controls[key];
    return mapping?.node && mapping?.input
      ? graph?.[mapping.node]?.inputs?.[mapping.input]
      : undefined;
  };
  const stack = loraStackConfig(meta);
  // FastH3 has no LoRA slot unless the stack runs LoRA work on another model.
  const loraStack =
    stack?.adapter === "radiance-tags-v1" &&
    !stack.model &&
    isFastH3(String(graphDefault("model") || ""))
      ? null
      : stack;
  // A mode on the profile's own controls keeps the profile's capability choices; its references
  // come from its own inputs.
  const {
    imageToImage: _imageToImage,
    startImage: _startImage,
    startImageRequired: _startImageRequired,
    ...sharedCapabilities
  } = meta.capabilities || {};
  const imageModes = Object.fromEntries(
    Object.entries(meta.imageModes || {}).map(([mode, variant]) => [
      mode,
      metadataFromJson(
        {
          graph: variant.graph || savedGraph,
          studio: {
            ...meta,
            ...variant,
            capabilities: variant.controls
              ? variant.capabilities || {}
              : { ...sharedCapabilities, ...variant.capabilities },
            // A mode's own prompting fields go over the profile's; without any it has none of its own.
            prompting: isObject(variant.prompting)
              ? { ...(isObject(meta.prompting) ? meta.prompting : {}), ...variant.prompting }
              : undefined,
            imageModes: undefined,
          },
        },
        file,
      ),
    ]),
  );
  const classes = [
    ...new Set(
      [graph, ...Object.values(imageModes).map((mode) => mode.graph)]
        .flatMap((value) => Object.values(value || {}).map((node) => node?.class_type))
        .filter((classType): classType is string => Boolean(classType)),
    ),
  ];
  return {
    id,
    profileId: `custom:${id}`,
    name: meta.name || id,
    description: meta.description || "Custom ComfyUI workflow",
    ...(meta.prompting && typeof meta.prompting === "object" && !Array.isArray(meta.prompting)
      ? { prompting: structuredClone(meta.prompting) }
      : {}),
    kind: meta.kind === "video" ? "video" : "image",
    family: meta.family || "custom",
    // Access profiles without Uncensored Models never see it.
    ...(meta.uncensored === true ? { uncensored: true } : {}),
    recipe: meta.recipe,
    graph,
    ...(Object.values(graph).some((node) => isRadianceNode(node?.class_type))
      ? { backend: "radiance" }
      : {}),
    controls,
    batchSize: controls.count ? batchSize : 1,
    options: meta.options || {},
    loraStack,
    imageModes,
    mediaInputs,
    metadataWarnings: (Array.isArray(meta.mediaInputs) ? meta.mediaInputs : [])
      .filter((input) => input?.control?.node && input?.control?.input && Number(input.max) > 1)
      .map(
        (input) =>
          `Reference input ${input.label || input.id} maps one image filename. Use separate mapped inputs for multiple references.`,
      ),
    promptComposition,
    requiredNodes:
      Array.isArray(meta.requiredNodes) && meta.requiredNodes.length ? meta.requiredNodes : classes,
    defaults: {
      model: graphDefault("model") || "",
      textEncoder: graphDefault("textEncoder") || "",
      vae: graphDefault("vae") || "",
      clipType: graphDefault("clipType") || "",
      weightDtype: graphDefault("weightDtype") || "",
      sampler: graphDefault("sampler") || "",
      scheduler: graphDefault("scheduler") || "",
      rebalance: graphDefault("rebalance") || "",
      width: graphDefault("width") || undefined,
      height: graphDefault("height") || undefined,
      steps: graphDefault("steps") || undefined,
      cfg: graphDefault("cfg") || undefined,
      denoise: graphDefault("denoise") || undefined,
      count:
        (countControl && savedGraph[countControl.node]?.inputs?.[countControl.input]) || undefined,
      frames: graphDefault("frames") || undefined,
      fps: graphDefault("fps") || undefined,
      duration: graphDefault("duration") || undefined,
      resolution: graphDefault("resolution") || "",
      ...meta.defaults,
    },
    aspectRatios: meta.aspectRatios || meta.aspects || [],
    aspectPolicy: meta.aspectPolicy === "reference" ? "reference" : "manual",
    capabilities: {
      cfg: Boolean(controls.cfg),
      lora: Boolean(loraStack),
      rebalance: Boolean(controls.rebalance),
      sampler: Boolean(controls.sampler),
      scheduler: Boolean(controls.scheduler),
      seed: Boolean(controls.seed),
      steps: Boolean(controls.steps),
      negativePrompt: Boolean(controls.negative),
      // Count always works for images: a profile with no batch control makes separate runs (domain/admission.ts).
      variations: meta.kind !== "video",
      batch: Boolean(controls.count),
      frames: Boolean(controls.frames),
      fps: Boolean(controls.fps),
      duration: Boolean(controls.duration),
      resolution: Boolean(controls.resolution),
      startImage: mediaInputs.length > 0 || Boolean(controls.startImage),
      startImageRequired: mediaInputs.some((item) => item.required || item.min > 0),
      imageToImage: meta.capabilities?.imageToImage === true || mediaInputs.length > 0,
      // A profile that does best without LoRAs: chats and Dream add none unless asked.
      ...(meta.capabilities?.defaultLoras === false ? { defaultLoras: false } : {}),
      denoise: Boolean(controls.denoise),
      textEncoder: Boolean(controls.textEncoder),
      vae: Boolean(controls.vae),
      clipType: Boolean(controls.clipType),
      weightDtype: Boolean(controls.weightDtype),
      ...meta.capabilities,
      ...(batchSize === 1 ? { batch: false } : {}),
    },
    path: file || "",
  };
}

export function validateGraph(graph?: StoredGraph | null) {
  if (!graph || typeof graph !== "object" || !Object.keys(graph).length)
    throw new Error("This file has no ComfyUI workflow in it.");
  for (const [id, node] of Object.entries(graph)) {
    if (!node?.class_type) throw new Error(`Workflow node ${id} is missing class_type.`);
    for (const value of Object.values(node.inputs || {})) {
      if (Array.isArray(value) && typeof value[0] === "string" && !graph[value[0]]) {
        throw new Error(`Workflow node ${id} references missing node ${value[0]}.`);
      }
    }
  }
}

const loaderOptionKeys: Partial<Record<string, string[]>> = {
  UNETLoader: ["unet_name"],
  CheckpointLoaderSimple: ["ckpt_name"],
  CLIPLoader: ["clip_name"],
  VAELoader: ["vae_name"],
  UpscaleModelLoader: ["model_name"],
  RadianceImageGenerate: ["model"],
  RadianceVideoGenerate: ["model"],
};

/** What each loader reads, in words, and the models subfolder ComfyUI reads it from. */
const loaderKinds: Partial<Record<string, [string, string]>> = {
  UNETLoader: ["diffusion model", "diffusion_models"],
  CheckpointLoaderSimple: ["checkpoint", "checkpoints"],
  CLIPLoader: ["text encoder", "text_encoders"],
  VAELoader: ["VAE", "vae"],
  UpscaleModelLoader: ["upscale model", "upscale_models"],
  RadianceImageGenerate: ["Radiance model", ""],
  RadianceVideoGenerate: ["Radiance model", ""],
};

type NodeInfo = { input?: { required?: Record<string, unknown> } };
function schemaOptions(info: Record<string, unknown>, classType: string, input: string) {
  const definition = (info?.[classType] as NodeInfo | undefined)?.input?.required?.[input];
  if (!Array.isArray(definition)) return [];
  if (Array.isArray(definition[0])) return definition[0];
  if (Array.isArray(definition[1]?.options)) return definition[1].options;
  return [];
}

/** Every model file the graph's loaders name that ComfyUI does not list: { file, kind, folder, classType }, once each. */
type MissingFile = { file: string; kind: string; folder: string; classType: string };
export function workflowMissingFiles(
  workflow: { graph?: StoredGraph | null } | null | undefined,
  info: Record<string, unknown> = {},
) {
  const found = new Map<string, MissingFile>();
  for (const node of Object.values(workflow?.graph || {})) {
    const keys = loaderOptionKeys[node?.class_type] || [];
    if (!keys.length || !info?.[node.class_type]) continue;
    for (const key of keys) {
      const selected = node.inputs?.[key];
      if (!selected || typeof selected !== "string") continue;
      if (schemaOptions(info, node.class_type, key).includes(selected)) continue;
      const [kind, folder] = loaderKinds[node.class_type] || ["file", "models"];
      found.set(`${folder}/${selected}`, {
        file: selected,
        kind,
        folder,
        classType: node.class_type,
      });
    }
  }
  return [...found.values()];
}

export function workflowOptionIssues(
  workflow: Parameters<typeof workflowMissingFiles>[0],
  info: Record<string, unknown> = {},
) {
  // Said as the file and where it goes; node ids mean nothing outside the graph editor.
  return workflowMissingFiles(workflow, info).map(({ file, kind, folder }) =>
    folder
      ? `Missing ${kind}: ${file}. Put it in ComfyUI's models/${folder} folder.`
      : `Radiance doesn't serve ${file}.`,
  );
}

export function allCustomWorkflowRecords({ dedupe = true } = {}): WorkflowRecord[] {
  const dir = userWorkflowsDir;
  const source = "custom";
  const items: WorkflowRecord[] = [];
  // profile/store.ts keeps each Studio profile's version and AI-Drafted marker beside them.
  const versions =
    readJson<Record<string, { aiDrafted?: boolean }>>(path.join(dir, ".studio-meta.json")) || {};
  // Dotfiles beside the profiles (.studio-meta.json) are Studio's records, not workflows.
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((name) => name.endsWith(".json") && !name.startsWith("."))
    : [];
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const raw = readJson<StudioDocument>(fullPath);
    if (!raw) {
      items.push({
        id: safeId(path.basename(file, ".json")),
        profileId: `custom:${safeId(path.basename(file, ".json"))}`,
        name: path.basename(file, ".json"),
        description: "This file isn't valid JSON.",
        kind: "image",
        family: "custom",
        graph: {},
        controls: {},
        requiredNodes: [],
        defaults: {},
        capabilities: {},
        path: fullPath,
        source,
        parseError: "Invalid JSON",
      });
      continue;
    }
    try {
      const drafted = versions[path.basename(file, ".json")]?.aiDrafted === true;
      items.push({
        ...metadataFromJson(raw, fullPath),
        source,
        raw,
        ...(drafted ? { aiDrafted: true } : {}),
      });
    } catch (error) {
      const message = (error as Error).message;
      items.push({
        id: safeId(path.basename(file, ".json")),
        profileId: `custom:${safeId(path.basename(file, ".json"))}`,
        name: path.basename(file, ".json"),
        description: message || "Couldn't read this workflow.",
        kind: "image",
        family: "custom",
        graph: {},
        controls: {},
        requiredNodes: [],
        defaults: {},
        capabilities: {},
        path: fullPath,
        source,
        parseError: message,
      });
    }
  }
  if (!dedupe) return items;
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function withinWorkflowRoot(file: string) {
  const resolved = path.resolve(file);
  const base = path.resolve(userWorkflowsDir);
  return resolved === base || resolved.startsWith(`${base}${path.sep}`);
}

/** Grok runs at its provider (providers/profiles.ts), never on a ComfyUI worker. */
export const usesGrokMedia = (workflow: { graph?: StoredGraph | null }) =>
  Object.values(workflow.graph || {}).some((node) => node.class_type === "GrokMedia");

/**
 * The profile folder's revision: every entry's name, inode, modified time and size. Profile writes
 * replace files (json-store.ts) or remove them, so any write by any path moves it; a stat per file
 * is far cheaper than reading and checking every profile again.
 */
function customWorkflowsRevision() {
  let names;
  try {
    names = fs.readdirSync(userWorkflowsDir).sort();
  } catch {
    return "";
  }
  return names
    .map((name) => {
      try {
        const stat = fs.statSync(path.join(userWorkflowsDir, name), { bigint: true });
        return `${name}:${stat.ino}:${stat.mtimeNs}:${stat.size}`;
      } catch {
        return name;
      }
    })
    .join("|");
}

// The checked profiles as of a folder revision. Shared between callers: treat them as read-only.
let checkedWorkflows: { revision: string | null; workflows: CheckedWorkflow[] } = {
  revision: null,
  workflows: [],
};

export function checkedCustomWorkflows() {
  const revision = customWorkflowsRevision();
  if (checkedWorkflows.revision === revision) return checkedWorkflows;
  const workflows = allCustomWorkflowRecords().filter((workflow): workflow is CheckedWorkflow => {
    try {
      validateGraph(workflow.graph);
      return Boolean(workflow.graph && Object.keys(workflow.graph).length);
    } catch {
      return false;
    }
  });
  checkedWorkflows = { revision, workflows };
  return checkedWorkflows;
}

export const loadCustomWorkflows = () => checkedCustomWorkflows().workflows;

/** The workflow a profile id names, on `backend` when it is one of the profile's. */
export function getCustomWorkflow(profileId: unknown, backend = "") {
  const workflow = loadCustomWorkflows().find(
    (workflow) =>
      workflow.profileId === profileId ||
      workflow.id === profileId ||
      `custom:${workflow.id}` === profileId,
  );
  // A run's own copy, so nothing it changes reaches the shared list.
  return workflow ? workflowOnBackend(structuredClone(workflow), backend) : null;
}

/** Provider batch width after choosing the backend and image mode for a request. */
export function customImageBatchSize(input: GenerationInput & { profileBackend?: string }) {
  const workflow = getCustomWorkflow(input.profileId, input.profileBackend);
  return workflow ? resolveImageMode(workflow, input).batchSize : undefined;
}

export function saveImportedWorkflow(raw: StudioDocument, meta: StudioMeta = {}) {
  const mergedMeta = {
    ...workflowMeta(raw),
    ...meta,
  };
  const { studio: _block, ...rest } = raw;
  const profile = { studio: mergedMeta, ...rest };
  const workflow = metadataFromJson(profile);
  mergedMeta.id = workflow.id;
  workflow.profileId = `custom:${workflow.id}`;
  fs.mkdirSync(userWorkflowsDir, { recursive: true });
  const file = path.join(userWorkflowsDir, `${workflow.id}.json`);
  writeJsonFile(file, profile);
  return { ...workflow, path: file };
}

/**
 * Removes every file backing an id. A record's filename can differ from its id,
 * so resolve real paths rather than guessing `<id>.json`.
 */
export function deleteImportedWorkflow(id: string) {
  const safe = safeId(id);
  const targets = allCustomWorkflowRecords({ dedupe: false }).filter(
    (record) => record.id === safe && record.path && withinWorkflowRoot(record.path),
  );
  const removed = [];
  for (const record of targets) {
    if (!fs.existsSync(record.path)) continue;
    fs.unlinkSync(record.path);
    removed.push(record.path);
  }
  if (!removed.length) throw new Error("Workflow file was not found.");
  return { ok: true, id: safe, removed };
}

function nodeInputsForClass(classType = "") {
  if (/KSampler/i.test(classType))
    return ["seed", "steps", "cfg", "sampler_name", "scheduler", "denoise"];
  if (/TextEncode/i.test(classType)) return ["text"];
  if (/Latent|Image/i.test(classType)) return ["width", "height", "batch_size"];
  if (/Video/i.test(classType)) return ["length", "fps", "width", "height"];
  return [];
}

export function detectWorkflowMetadata(
  raw: StudioDocument,
  fallbackName = "",
  _info: Record<string, unknown> = {},
) {
  const existing = workflowMeta(raw);
  const graph = graphFromJson(raw);
  const nodes = Object.entries(graph || {}).map(([id, node]) => ({
    id,
    classType: node?.class_type || "",
    title: String(node?._meta?.title || ""),
    inputs: node?.inputs || {},
  }));
  const textNodes = nodes.filter(
    (node) =>
      /TextEncode/i.test(node.classType) && ("text" in node.inputs || "prompt" in node.inputs),
  );
  const latentNode = nodes.find(
    (node) => /Latent/i.test(node.classType) && ("width" in node.inputs || "height" in node.inputs),
  );
  const samplerNode = nodes.find((node) => /Sampler/i.test(node.classType));
  const videoNode = nodes.find(
    (node) => /Video/i.test(node.classType) && ("length" in node.inputs || "fps" in node.inputs),
  );
  const imageLoader = nodes.find(
    (node) => node.classType === "LoadImage" && "image" in node.inputs,
  );
  const controls = {
    ...existing.controls,
  };
  // Connections the workflow didn't declare itself: found by node type and order, worth a second look.
  const guessed: string[] = [];
  const set = (key: string, node: (typeof nodes)[number] | undefined, input: string) => {
    if (!controls[key] && node && input && input in node.inputs) {
      controls[key] = { node: node.id, input };
      guessed.push(key);
    }
  };
  set("prompt", textNodes[0], "text" in (textNodes[0]?.inputs || {}) ? "text" : "prompt");
  set("negative", textNodes[1], "text" in (textNodes[1]?.inputs || {}) ? "text" : "prompt");
  set("width", latentNode || videoNode, "width");
  set("height", latentNode || videoNode, "height");
  set("count", latentNode, "batch_size");
  set("seed", samplerNode, "seed");
  set("steps", samplerNode, "steps");
  set("cfg", samplerNode, "cfg");
  set("sampler", samplerNode, "sampler_name");
  set("scheduler", samplerNode, "scheduler");
  set("denoise", samplerNode, "denoise");
  set("frames", videoNode, "length");
  set("fps", videoNode, "fps");
  set("startImage", imageLoader, "image");
  const hasVideo = nodes.some((node) => /Video|VHS|Wan/i.test(node.classType));
  const id = safeId(existing.id || fallbackName || "imported-workflow");
  return {
    id,
    name: existing.name || fallbackName || id,
    description: existing.description || "Imported ComfyUI workflow",
    kind: existing.kind === "video" || hasVideo ? "video" : "image",
    family: existing.family || "custom",
    controls,
    guessed,
    loraStack: existing.loraStack || null,
    defaults: existing.defaults || {},
    capabilities: {
      ...existing.capabilities,
      ...(controls.startImage ? { startImage: true, imageToImage: true } : {}),
    },
    mediaInputs: Array.isArray(existing.mediaInputs)
      ? existing.mediaInputs
      : controls.startImage
        ? [
            {
              id: "reference",
              kind: "image",
              label: "Reference image",
              required: false,
              min: 0,
              max: 1,
              control: controls.startImage,
            },
          ]
        : [],
    promptComposition: existing.promptComposition || null,
    aspectRatios: existing.aspectRatios || existing.aspects || [],
    aspectPolicy: existing.aspectPolicy === "reference" ? "reference" : "manual",
    nodes: nodes.map((node) => ({
      id: node.id,
      classType: node.classType,
      title: node.title,
      inputs: Object.keys(node.inputs || {}),
      suggestedInputs: nodeInputsForClass(node.classType).filter((input) => input in node.inputs),
    })),
  };
}
