import fs from "node:fs";
import path from "node:path";

import type { Express } from "express";

import { type RouteAccount, type RouteRun, directRoute } from "../domain/direct-route.ts";
import {
  type StudioDocument,
  backendIdsOf,
  metadataFromJson,
  profileBackendLabels,
  profileOnBackend,
  userWorkflowsDir,
  validateGraph,
  workflowMissingFiles,
} from "../generation/custom-workflows.ts";
import { adminRefusal, fromChat } from "../http/route-access.ts";
import { writeBytesFile } from "../persistence/json-store.ts";
import { isRadianceNode } from "../providers/radiance.ts";
import { logWarning } from "../runtime/crash-log.ts";
import { type Origin, guideStore, hashOf, profileStore, validId } from "./store.ts";

type NodeInfo = Record<string, unknown>;
type VersionOptions = {
  baseHash?: string;
  by?: string;
  info?: NodeInfo | null;
  origin?: Origin;
  aiDrafted?: boolean;
  note?: string;
};
type ProfileHandler = (
  ...args: Parameters<RouteRun>
) => Record<string, unknown> | Promise<Record<string, unknown>>;
type EditorOptions = {
  objectInfo?: (kind?: string) => Promise<NodeInfo | null>;
  onSaved?: (id: string) => unknown;
  accountName?: (account: RouteAccount) => string;
};

/**
 * Studio owns editable runtime profiles and their version history; ai is a read-only seed.
 */
const fileFor = (id: string) => path.join(userWorkflowsDir, `${id}.json`);
const metaOf = (raw: StudioDocument | null | undefined) => raw?.studio;

/** Every profile file Studio holds, by its file name. */
export function listEditableProfiles() {
  if (!fs.existsSync(userWorkflowsDir)) return [];
  const versions = profileStore({ workflowsDir: userWorkflowsDir }).metas();
  return fs
    .readdirSync(userWorkflowsDir)
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .map((name) => {
      const id = name.slice(0, -5);
      let raw: StudioDocument | null = null;
      try {
        raw = JSON.parse(fs.readFileSync(path.join(userWorkflowsDir, name), "utf8"));
      } catch {
        /* listed as unreadable */
      }
      const meta = metaOf(raw) || {};
      const version = versions[id] || null;
      return {
        id,
        profileId: `custom:${meta.id || id}`,
        name: String(meta.name || id),
        kind: meta.kind === "video" ? "video" : "image",
        family: String(meta.family || ""),
        readable: Boolean(raw),
        version: version?.version || 0,
        ...(version?.editedAt ? { editedAt: version.editedAt } : {}),
        origin: version?.origin || "seed",
        aiDrafted: version?.aiDrafted === true,
        uncensored: meta.uncensored === true,
        // A combined profile's current backend.
        ...(raw && backendIdsOf(raw).length ? { backend: profileOnBackend(raw).backend } : {}),
      };
    })
    .filter((item) => validId(item.id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function readEditableProfile(id: string) {
  if (!validId(id) || !fs.existsSync(fileFor(id)))
    throw Object.assign(new Error("That model was not found."), { status: 404 });
  const text = fs.readFileSync(fileFor(id), "utf8");
  return {
    id,
    text,
    hash: hashOf(text),
    version: profileStore({ workflowsDir: userWorkflowsDir }).meta(id),
  };
}

/** Whether a profile id is in use now or was ever held by Studio (so a new draft never reuses it). */
export function profileIdTaken(id: string) {
  return (
    !validId(id) ||
    fs.existsSync(fileFor(id)) ||
    profileStore({ workflowsDir: userWorkflowsDir }).known(id)
  );
}

/**
 * Adds a new profile, checked like any edit, as its first version with its origin and draft marker.
 */
export function createEditableProfile(
  id: string,
  text: unknown,
  { by = "", info = null, origin = "ai", aiDrafted = true, note = "" }: VersionOptions = {},
) {
  if (!validId(id))
    throw Object.assign(
      new Error("Choose a model ID: lowercase letters, digits, dots, dashes or underscores."),
      { status: 400 },
    );
  if (profileIdTaken(id))
    throw Object.assign(new Error("That model ID is already in use or was used before."), {
      status: 409,
    });
  const checked = validateProfileText(id, text, { info });
  if (!checked.ok) throw Object.assign(new Error(checked.errors[0]), { status: 400, checked });
  const next = String(text).endsWith("\n") ? String(text) : `${text}\n`;
  writeBytesFile(fileFor(id), next);
  profileStore({ workflowsDir: userWorkflowsDir }).record(id, next, {
    by,
    origin,
    aiDrafted,
    note,
  });
  return { ...readEditableProfile(id), warnings: checked.warnings };
}

/** Clears AI-Drafted on a profile: an administrator reviewed it, so it follows access profiles. */
export function approveEditableProfile(id: string, { by = "", baseHash = "" } = {}) {
  const { hash } = readEditableProfile(id);
  if (baseHash && baseHash !== hash)
    throw Object.assign(
      new Error("This model changed since you opened it. Reload it before approving."),
      { status: 409 },
    );
  return profileStore({ workflowsDir: userWorkflowsDir }).approve(id, { by });
}

/**
 * Checks edited text before it is saved. Errors stop the save: it must parse,
 * keep its id, name the profile, carry a valid graph and point every control at
 * a node and input that exist. Warnings don't: node types and model files
 * ComfyUI doesn't know, or ComfyUI being unreachable to ask.
 */
export function validateProfileText(
  id: string,
  text: unknown,
  { info = null }: { info?: NodeInfo | null } = {},
) {
  const errors = [];
  const warnings: string[] = [];
  let raw: StudioDocument;
  try {
    raw = JSON.parse(String(text ?? ""));
  } catch (error) {
    return {
      ok: false,
      errors: [`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`],
      warnings,
    };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ok: false, errors: ["The profile must be a JSON object."], warnings };
  const meta = metaOf(raw);
  if (!meta || typeof meta !== "object")
    errors.push("Missing the studio block that describes the profile.");
  else {
    if (!String(meta.name || "").trim()) errors.push(`studio.name is required.`);
    if (meta.id && meta.id !== id)
      errors.push(`studio.id must stay "${id}"; save a copy under a new file to rename it.`);
    if (meta.kind && !["image", "video"].includes(meta.kind))
      errors.push(`studio.kind must be image or video.`);
    if ("uncensored" in meta && typeof meta.uncensored !== "boolean")
      errors.push(`studio.uncensored must be true or false.`);
    if ("backends" in meta) {
      const ids = backendIdsOf(raw);
      if (!ids.length) errors.push("studio.backends must hold at least one backend.");
      for (const backend of ids)
        if (!Object.hasOwn(profileBackendLabels, backend))
          errors.push(
            `studio.backends.${backend} isn't a backend Studio runs: use ${Object.keys(profileBackendLabels).join(" or ")}.`,
          );
      if (meta.backend !== undefined && !ids.includes(meta.backend))
        errors.push("studio.backend must name one of studio.backends.");
    }
  }
  // A combined profile is checked on each of its backends, as each of them may run.
  const backends = backendIdsOf(raw);
  for (const backend of backends.length ? backends : [""]) {
    const where = backend ? `studio.backends.${backend}: ` : "";
    const view = backend ? profileOnBackend(raw, backend).raw : raw;
    const checked = checkGraph(view, id, { info, where });
    errors.push(...checked.errors);
    for (const warning of checked.warnings) if (!warnings.includes(warning)) warnings.push(warning);
  }
  return { ok: !errors.length, errors, warnings, raw: errors.length ? undefined : raw };
}

/** The graph and control checks for one single-graph profile (`where` prefixes each message). */
function checkGraph(
  raw: StudioDocument,
  id: string,
  { info, where = "" }: { info: NodeInfo | null; where?: string },
) {
  const errors = [];
  const warnings = [];
  const meta = metaOf(raw);
  if (meta && typeof meta === "object") {
    if (!meta.controls || typeof meta.controls !== "object")
      errors.push(`${where}studio.controls is required.`);
    else if (!meta.controls.prompt) errors.push(`${where}studio.controls.prompt is required.`);
  }
  let workflow = null;
  try {
    workflow = metadataFromJson(raw, fileFor(id));
    validateGraph(workflow.graph);
  } catch (error) {
    errors.push(`${where}${error instanceof Error ? error.message : String(error)}`);
  }
  if (workflow && meta) {
    for (const [key, target] of Object.entries(meta.controls || {})) {
      if (!target || typeof target !== "object" || !("node" in target)) continue;
      const node = workflow.graph?.[String(target.node)];
      if (!node)
        errors.push(
          `${where}controls.${key} points at node ${target.node}, which isn't in the graph.`,
        );
      else if (target.input && !(String(target.input) in (node.inputs || {})))
        errors.push(
          `${where}controls.${key} points at input "${target.input}", which node ${target.node} (${node.class_type}) doesn't have.`,
        );
    }
    const nodeTypes = [
      ...new Set(Object.values(workflow.graph || {}).map((node) => node?.class_type)),
    ];
    const radiance = nodeTypes.some(isRadianceNode);
    const backend = radiance ? "Radiance" : "ComfyUI";
    if (info && Object.keys(info).some((type) => radiance === isRadianceNode(type))) {
      // Radiance writes its own outputs. These two nodes only describe them in the profile.
      const unknown = nodeTypes.filter(
        (type) => type && !info[type] && !(radiance && ["SaveImage", "SaveVideo"].includes(type)),
      );
      if (unknown.length)
        warnings.push(`${where}${backend} doesn't know these node types: ${unknown.join(", ")}.`);
      for (const { file, kind, folder } of workflowMissingFiles(workflow, info))
        warnings.push(
          folder
            ? `${where}ComfyUI doesn't list the ${kind} ${file} (models/${folder}).`
            : `${where}Radiance doesn't serve ${file}.`,
        );
    } else
      warnings.push(`${backend} couldn't be asked, so node types and model files weren't checked.`);
  }
  return { errors, warnings };
}

/**
 * Saves a checked edit: the edit is recorded, and a stale base is refused.
 * Every save is also a version (profile/store.ts); an AI draft (`origin` "ai", `aiDrafted`) is marked
 * so, and any other save clears the marker.
 */
export function saveEditableProfile(
  id: string,
  text: unknown,
  {
    baseHash = "",
    by = "",
    info = null,
    origin = "studio",
    aiDrafted = false,
  }: VersionOptions = {},
) {
  const current = readEditableProfile(id);
  if (baseHash && baseHash !== current.hash)
    throw Object.assign(
      new Error("This model changed since you opened it. Reload it, then make your edit again."),
      { status: 409 },
    );
  const checked = validateProfileText(id, text, { info });
  if (!checked.ok) throw Object.assign(new Error(checked.errors[0]), { status: 400, checked });
  // Saved as written, so the diff the editor showed is the change on disk.
  const next = String(text).endsWith("\n") ? String(text) : `${text}\n`;
  writeBytesFile(fileFor(id), next);
  const store = profileStore({ workflowsDir: userWorkflowsDir });
  store.record(id, next, { by, origin, aiDrafted });
  return { ...readEditableProfile(id), warnings: checked.warnings, version: store.meta(id) };
}

/**
 * Points every profile that names `from` at `to` instead (a Library update's new file), each as a
 * new version that keeps its AI-Drafted marker. Returns the names of the profiles it moved.
 */
export function repointProfiles(from: string, to: string, { by = "update" } = {}) {
  if (!from || !to || from === to) return [];
  const versions = profileStore({ workflowsDir: userWorkflowsDir }).metas();
  const moved = [];
  for (const profile of listEditableProfiles()) {
    const current = readEditableProfile(profile.id);
    if (!current.text.includes(JSON.stringify(from))) continue;
    try {
      saveEditableProfile(
        profile.id,
        current.text.replaceAll(JSON.stringify(from), JSON.stringify(to)),
        { baseHash: current.hash, by, aiDrafted: versions[profile.id]?.aiDrafted === true },
      );
      moved.push(profile.name);
    } catch (error) {
      // It keeps the old file, which then stays for it.
      logWarning(
        `Couldn't move the ${profile.name} profile to ${to}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return moved;
}

/**
 * Restores an earlier version as a new version, checked like any edit.
 * @param {string} id
 * @param {number} version
 * @param {{by?: string, baseHash?: string, info?: Record<string, unknown> | null, origin?: string}} options
 */
export function revertEditableProfile(
  id: string,
  version: number,
  { by = "", baseHash = "", info = null, origin = "studio" }: VersionOptions = {},
) {
  const store = profileStore({ workflowsDir: userWorkflowsDir });
  const old = store.version(id, version);
  // A version from before a rename names the old id; it comes back as this one.
  if (old.id !== id) {
    const raw = JSON.parse(old.text);
    raw.studio = { ...raw.studio, id };
    old.text = `${JSON.stringify(raw, null, 2)}\n`;
  }
  return saveEditableProfile(id, old.text, { baseHash, by, info, origin });
}

/** A failed profile route's answer: the error's status (400 by default) and any check results. */
export const failure = (value: unknown) => {
  const error = value as {
    status?: number;
    message?: string;
    checked?: { errors?: string[]; warnings?: string[] };
  };
  return {
    status: error?.status || 400,
    payload: {
      error: error?.message,
      ...(error?.checked ? { errors: error.checked.errors, warnings: error.checked.warnings } : {}),
    },
  };
};

/**
 * An administrator's Library › Profiles route, shared with MCP's admin tools (domain/direct-route.ts):
 * it answers `{ ok: true, ...handler(account, input) }`, or a thrown error with its status.
 * @param {object} app
 * @param {string} method
 * @param {string} path
 * @param {(...args: Parameters<import('../domain/direct-route.ts').RouteRun>) => Record<string, unknown> | Promise<Record<string, unknown>>} handler
 */
export function profileRoute(app: object, method: string, path: string, handler: ProfileHandler) {
  directRoute(app, method, path, async (account, input) => {
    const refused = adminRefusal(account);
    if (refused) return refused;
    try {
      return { status: 200, payload: { ok: true, ...(await handler(account, input)) } };
    } catch (error) {
      return failure(error);
    }
  });
}

export function registerProfileEditorRoutes(
  app: Express,
  { objectInfo = async () => null, onSaved = () => {}, accountName = () => "" }: EditorOptions = {},
) {
  const info = async (kind?: string) => {
    try {
      return await objectInfo(kind);
    } catch {
      return null;
    }
  };
  app.use("/api/profiles/editable", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  const route = (method: string, path: string, handler: ProfileHandler) =>
    profileRoute(app, method, path, handler);
  route("GET", "/api/profiles/editable", () => {
    const guides = guideStore();
    const stored = guides.read();
    return {
      profiles: listEditableProfiles().map((profile) => {
        if (!profile.readable) return profile;
        const guide = guides.resolve(
          { id: profile.profileId, family: profile.family || "custom", kind: profile.kind },
          stored,
        );
        return guide ? { ...profile, guideId: guide.packId } : profile;
      }),
    };
  });
  route("GET", "/api/profiles/editable/:id", (_account, { params }) =>
    readEditableProfile(params.id),
  );
  route("POST", "/api/profiles/editable/:id/check", async (_account, { params, body }) => {
    const current = readEditableProfile(params.id);
    const kind = metaOf(
      (() => {
        try {
          return JSON.parse(current.text);
        } catch {
          return null;
        }
      })(),
    )?.kind;
    const { raw: _raw, ...checked } = validateProfileText(params.id, body?.text, {
      info: await info(kind),
    });
    return { check: checked };
  });
  for (const [method, path, create] of [
    ["POST", "/api/profiles/editable", true],
    ["PUT", "/api/profiles/editable/:id", false],
  ] as const)
    route(method, path, async (account, { params, body }) => {
      const id = create ? String(body?.id || "") : params.id;
      let kind = "image";
      try {
        kind = metaOf(JSON.parse(String(body?.text || "")))?.kind || "image";
      } catch {
        /* the check reports it */
      }
      // From chat (MCP's admin tools) the version's origin is chat; a draft stays AI-Drafted until approved.
      const chat = fromChat(account);
      const saved = (create ? createEditableProfile : saveEditableProfile)(id, body?.text, {
        baseHash: String(body?.baseHash || ""),
        by: accountName(account),
        info: await info(kind),
        origin: chat ? "chat" : "studio",
        aiDrafted: chat && body?.draft === true,
      });
      await onSaved(id);
      return saved;
    });
}
