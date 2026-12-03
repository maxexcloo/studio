import path from "node:path";

import type { Profile } from "../frontend/src/types.ts";
import { catalogueDownloadsForFile } from "./catalogue-downloads.js";
import {
  allCustomWorkflowRecords,
  backendIdsOf,
  detectWorkflowMetadata,
  graphFromJson,
  profileOnBackend,
  usesGrokMedia,
  validateGraph,
  workflowMissingFiles,
  workflowOptionIssues,
} from "./custom-workflows.js";
import type { NodeId } from "./domain/workflow-modes.ts";
import { workflowRisks } from "./domain/workflow-risk.ts";
import { dataDir } from "./persistence/data-dir.ts";
import { readRuntimeDocument, writeRuntimeDocument } from "./persistence/runtime.ts";
import { validateProfileText } from "./profile/editor.js";
import { isRadianceNode } from "./providers/radiance.ts";

type WorkflowPreferences = { lastUsed: Record<string, string> };
type Graph = Record<NodeId, { class_type?: string; inputs?: Record<string, unknown> } | null>;
type Mapping = { node?: NodeId; input?: string };
type WorkflowMode = { graph?: Graph };
type WorkflowDefinition = {
  graph?: Graph;
  imageModes?: Record<string, WorkflowMode>;
  kind?: string;
  metadataWarnings?: string[];
  parseError?: string;
  loraStack?: { node: NodeId; adapter?: string };
  mediaInputs?: {
    id: string;
    label?: string;
    min: number;
    max: number;
    control?: Mapping;
    strength?: { node: NodeId; input: string };
  }[];
  requiredNodes?: string[];
  controls?: Record<string, Mapping>;
};
type WorkflowRecord = WorkflowDefinition & {
  id: string;
  profileId: string;
  name: string;
  description?: string;
  kind: string;
  family?: string;
  aiDrafted?: boolean;
  capabilities?: Profile["capabilities"];
  defaults?: Profile["defaults"];
  aspectPolicy?: string;
  path?: string;
};
type CatalogueProfile = Profile & {
  description?: string;
  missing?: { label: string; nodePack?: { name: string }; detail?: string; part?: string }[];
};

let preferencesCache: WorkflowPreferences | null = null;
let preferencesSaveTimer: ReturnType<typeof setTimeout> | null = null;

/** Last use of profiles that still exist, so a removed profile's clears itself. */
function ofExistingProfiles({ lastUsed }: WorkflowPreferences): WorkflowPreferences {
  const ids = new Set(allCustomWorkflowRecords({ dedupe: false }).map((item) => item.profileId));
  return {
    lastUsed: Object.fromEntries(Object.entries(lastUsed).filter(([id]) => ids.has(id))),
  };
}

export function loadWorkflowPreferences() {
  if (preferencesCache) return preferencesCache;
  const raw = readRuntimeDocument(
    dataDir,
    "workflow-preferences",
  ) as Partial<WorkflowPreferences> | null;
  preferencesCache = raw
    ? ofExistingProfiles({
        lastUsed: raw.lastUsed && typeof raw.lastUsed === "object" ? raw.lastUsed : {},
      })
    : { lastUsed: {} };
  return preferencesCache;
}

export function saveWorkflowPreferences(
  preferences: WorkflowPreferences,
  { immediate = false } = {},
) {
  preferencesCache = preferences;
  if (!immediate) {
    if (!preferencesSaveTimer) {
      preferencesSaveTimer = setTimeout(() => {
        preferencesSaveTimer = null;
        saveWorkflowPreferences(preferencesCache!, { immediate: true });
      }, 300);
    }
    return;
  }
  if (preferencesSaveTimer) {
    clearTimeout(preferencesSaveTimer);
    preferencesSaveTimer = null;
  }
  preferencesCache = ofExistingProfiles(preferences);
  writeRuntimeDocument(dataDir, "workflow-preferences", preferencesCache);
}

/** Saves a change still in its debounce; Studio's exit calls it while the database is open. */
export function flushWorkflowPreferences() {
  if (preferencesSaveTimer) saveWorkflowPreferences(preferencesCache!, { immediate: true });
}

/** Moves last use to the id `canonical` gives each (merged profiles), the latest winning, saved at once. */
export function repointWorkflowPreferences(canonical: (id: string) => string) {
  const lastUsed: WorkflowPreferences["lastUsed"] = {};
  for (const [id, when] of Object.entries(loadWorkflowPreferences().lastUsed)) {
    const kept = canonical(id);
    if (!lastUsed[kept] || String(when) > String(lastUsed[kept])) lastUsed[kept] = when;
  }
  saveWorkflowPreferences({ lastUsed }, { immediate: true });
}

export function markWorkflowUsed(profileId?: string) {
  const current = loadWorkflowPreferences();
  if (!profileId) return current;
  const next = {
    lastUsed: { ...current.lastUsed, [profileId]: new Date().toISOString() },
  };
  saveWorkflowPreferences(next);
  return next;
}

function controlsList(controls: WorkflowDefinition["controls"] = {}) {
  return Object.keys(controls).filter((key) => controls[key]?.node && controls[key]?.input);
}

/** A custom workflow's issues and warnings, with what it lacks on the worker (`info`). */
export function validateWorkflow(workflow: WorkflowDefinition, info: Record<string, unknown> = {}) {
  // Grok and Radiance run the graph themselves, taking references by role rather than by input and
  // saving their own output, so ComfyUI has nothing to check.
  const atProvider =
    usesGrokMedia(workflow) ||
    Object.values(workflow.graph || {}).some((node) => isRadianceNode(node?.class_type));
  // Without ComfyUI's node list we can't tell a missing node from an offline server,
  // so node checks are skipped and the result is marked unverified instead.
  const online = Object.keys(info || {}).length > 0;
  const issues: string[] = [];
  const warnings = [...(workflow.metadataWarnings || [])];
  if (workflow.parseError) issues.push(workflow.parseError);
  try {
    validateGraph(workflow.graph);
  } catch (error) {
    issues.push((error as Error).message);
  }
  if (workflow.loraStack) {
    const node = workflow.graph?.[workflow.loraStack.node];
    const expected = loraLoaders[workflow.loraStack.adapter || ""] ?? "Power Lora Loader (rgthree)";
    if (!node) issues.push(`Configured LoRA loader node is missing: ${workflow.loraStack.node}`);
    else if (expected && node.class_type !== expected)
      issues.push(`Configured LoRA node must be ${expected}: ${workflow.loraStack.node}`);
  }
  // References may be read only by a mode's graph (`imageModes`, such as Reference's).
  const graphs = [
    workflow.graph,
    ...Object.values(workflow.imageModes || {}).map((mode) => mode?.graph),
  ];
  const graphNode = (id: NodeId) => graphs.map((graph) => graph?.[id]).find(Boolean);
  for (const mediaInput of workflow.mediaInputs || []) {
    if (mediaInput.min > mediaInput.max)
      issues.push(
        `Reference input ${mediaInput.label || mediaInput.id} requires ${mediaInput.min} images but its mapping accepts one filename.`,
      );
    if (atProvider) continue;
    const mapping = mediaInput.control;
    const node = mapping?.node ? graphNode(mapping.node) : null;
    if (!mapping?.node || !mapping?.input)
      issues.push(`Media input ${mediaInput.id} does not have a graph mapping.`);
    else if (!node) issues.push(`Mapped media input node is missing: ${mapping.node}`);
    else if (!(mapping.input in (node.inputs || {})))
      issues.push(`Mapped media input is missing: ${mapping.node}.${mapping.input}`);
    const strength = mediaInput.strength;
    if (strength && !(strength.input in (graphNode(strength.node)?.inputs || {})))
      issues.push(`Mapped reference strength is missing: ${strength.node}.${strength.input}`);
  }
  if (online) {
    for (const classType of workflow.requiredNodes || []) {
      if (classType && !info[classType]) issues.push(`Missing node class: ${classType}`);
    }
  }
  issues.push(...workflowOptionIssues(workflow, info));
  const graph = workflow.graph || {};
  for (const [key, mapping] of Object.entries(workflow.controls || {})) {
    if (!mapping?.node || !mapping?.input) continue;
    const node = graph[mapping.node];
    if (!node) {
      issues.push(`Mapped ${key} node is missing: ${mapping.node}`);
      continue;
    }
    if (!(mapping.input in (node.inputs || {})))
      issues.push(`Mapped ${key} input is missing: ${mapping.node}.${mapping.input}`);
  }
  if (workflow.kind !== "image" && workflow.kind !== "video")
    issues.push(`Unsupported workflow kind: ${workflow.kind}`);
  if (
    workflow.graph &&
    Object.keys(workflow.graph).length &&
    !atProvider &&
    !Object.values(workflow.graph).some((node) =>
      /Save|Preview|Video/i.test(node?.class_type || ""),
    )
  ) {
    warnings.push("The workflow has no Save Image or other output node.");
  }
  return {
    ok: issues.length === 0,
    unverified: !online && !atProvider,
    issues,
    warnings,
    missingNodes: issues
      .filter((issue) => issue.startsWith("Missing node class:"))
      .map((issue) => issue.replace("Missing node class:", "").trim()),
    missingParts: missingFileParts(workflow, info),
  };
}

const loraLoaders: Partial<Record<string, string>> = {
  "rgthree-stack-v1": "Lora Loader Stack (rgthree)",
  "radiance-tags-v1": "",
};
const loaderParts: Partial<Record<string, string>> = { CLIPLoader: "encoder", VAELoader: "vae" };

/** The files an imported workflow lacks, shaped like a family's missing parts, with a download where Studio's catalogue has that exact file. */
function missingFileParts(workflow: WorkflowDefinition, info: Record<string, unknown>) {
  return workflowMissingFiles(workflow, info).map(({ file, folder, classType }) => ({
    part: loaderParts[classType] || "model",
    label: file,
    detail: `Put ${file} in ComfyUI's models/${folder} folder.`,
    downloads: catalogueDownloadsForFile(file, folder),
  }));
}

function automaticTags(
  item: {
    id: string;
    source: string;
    kind: string;
    capabilities?: Profile["capabilities"];
    family?: string;
  },
  prefs: WorkflowPreferences,
) {
  const tags = [];
  if (prefs.lastUsed[item.id]) tags.push("Recent");
  tags.push(item.source === "builtin" ? "Built-in" : "Custom");
  tags.push(item.kind === "video" ? "Video" : "Image");
  if (item.capabilities?.imageToImage) tags.push("Image edit");
  if (item.family) tags.push(item.family);
  return [...new Set(tags)];
}

export function workflowSummaries({
  info = {},
  profiles = [],
  preferences = loadWorkflowPreferences(),
}: {
  info?: Record<string, unknown>;
  profiles?: readonly CatalogueProfile[];
  preferences?: WorkflowPreferences;
} = {}) {
  const summaries = [];
  const online = Object.keys(info || {}).length > 0;
  const customRecords: WorkflowRecord[] = allCustomWorkflowRecords();
  const customByProfile = new Map(customRecords.map((workflow) => [workflow.profileId, workflow]));
  for (const profile of profiles) {
    const isCustom = profile.id.startsWith("custom:");
    const custom = isCustom ? customByProfile.get(profile.id) : null;
    const id = profile.id;
    const summary = {
      id,
      profileId: profile.id,
      workflow: profile.workflow,
      name: profile.displayName || profile.label,
      description: profile.description || "",
      kind: profile.kind,
      family: profile.family,
      ...(profile.uncensored ? { uncensored: true } : {}),
      ...(profile.aiDrafted || custom?.aiDrafted ? { aiDrafted: true } : {}),
      familyName: profile.familyName || "",
      source: custom || isCustom ? "custom" : "builtin",
      deleteId: custom ? custom.id : isCustom ? profile.id.replace(/^custom:/, "") : "",
      controls: [],
      capabilities: profile.capabilities || {},
      mediaInputs: profile.mediaInputs || custom?.mediaInputs || [],
      aspectPolicy: profile.aspectPolicy || custom?.aspectPolicy || "manual",
      defaults: profile.defaults || {},
      path: custom?.path || "",
      lastUsedAt: preferences.lastUsed[id] || "",
      // Built-in families know exactly which files they still lack.
      validation: {
        ok: profile.ready !== false,
        unverified: !online,
        // A missing node pack gets its install steps from the setup panel, not as an issue line.
        issues: (profile.missing || [])
          .filter((item) => !item.nodePack)
          .map((item) => item.detail || item.label),
        warnings: [],
        missingNodes: [],
        missingPacks: (profile.missing || []).flatMap((item) =>
          item.nodePack ? [item.nodePack.name] : [],
        ),
        missingFiles: (profile.missing || [])
          .filter((item) => item.part !== "comfy")
          .map((item) => item.label),
        // ComfyUI itself is too old for this family: no download fixes that.
        outdatedComfy: (profile.missing || []).some(
          (item) => item.part === "comfy" && !item.nodePack,
        ),
      },
    };
    summaries.push({ ...summary, tags: automaticTags(summary, preferences) });
  }

  const known = new Set(summaries.map((item) => item.profileId));
  for (const workflow of customRecords) {
    if (known.has(workflow.profileId)) continue;
    const validation = validateWorkflow(workflow, info);
    const summary = {
      id: workflow.profileId,
      profileId: workflow.profileId,
      workflow: workflow.profileId,
      name: workflow.name,
      description: workflow.description || "",
      kind: workflow.kind,
      family: workflow.family,
      source: "custom",
      deleteId: workflow.id,
      controls: controlsList(workflow.controls),
      capabilities: workflow.capabilities || {},
      mediaInputs: workflow.mediaInputs || [],
      aspectPolicy: workflow.aspectPolicy || "manual",
      defaults: workflow.defaults || {},
      path: workflow.path || "",
      lastUsedAt: preferences.lastUsed[workflow.profileId] || "",
      validation,
    };
    summaries.push({ ...summary, tags: automaticTags(summary, preferences) });
  }
  return summaries
    .filter((item) => item.source !== "builtin" || !online || item.validation.ok)
    .sort((a, b) => {
      const recent = Date.parse(b.lastUsedAt || "0") - Date.parse(a.lastUsedAt || "0");
      if (recent) return recent;
      return a.name.localeCompare(b.name);
    });
}

type WorkflowDocument = Record<string, unknown> & {
  graph?: Graph;
  studio?: Record<string, unknown> & { imageModes?: Record<string, WorkflowMode> };
};

export function previewWorkflowImport(
  raw: WorkflowDocument,
  filename = "",
  info: Record<string, unknown> = {},
) {
  const source = profileOnBackend(raw).raw;
  const graph = graphFromJson(source);
  const detected = detectWorkflowMetadata(
    { ...source, graph },
    path.basename(filename || "", path.extname(filename || "")),
  );
  const validation = validateProfileText(detected.id, JSON.stringify(raw), { info });
  const backends = backendIdsOf(raw);
  const graphs = (backends.length ? backends : [""]).flatMap((backend) => {
    const view: WorkflowDocument = profileOnBackend(raw, backend).raw;
    return [
      graphFromJson(view),
      ...Object.values(view.studio?.imageModes || {}).map((mode) => mode?.graph),
    ];
  });
  return {
    filename,
    graph,
    declared: raw.studio,
    detected,
    format: "studio-profile",
    hasStudioBlock: true,
    validation: { ok: validation.ok, issues: validation.errors, warnings: validation.warnings },
    risks: graphs.flatMap(workflowRisks),
  };
}
