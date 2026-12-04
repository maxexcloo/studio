/**
 * MCP's admin tools (design §6): an administrator's chat manages the Library, downloads, the
 * catalogue, profiles, guides and accounts' groups through the same routes the UI uses
 * (library/routes.ts, model/download-routes.ts, profile/editor.ts, profile/routes.ts,
 * multi-user-auth.ts), with the administrator's own credential, so the same validation, Undo and
 * versioning apply and every change records chat as its origin. Registered only for the admin
 * scope (mcp.ts): an administrator's own MCP token, or a gateway-linked administrator while Chat
 * Gateway Admin Tools is on.
 *
 * Nothing irreversible is exposed: edits are new versions, Cancel only stops a download (its
 * partial file stays for Resume), an update keeps the old file until the new one verifies, Combine
 * Backends and Merge Duplicate Profiles keep the replaced profiles' versions, only
 * an empty group can be deleted, a model file goes only with its catalogue entry (catalogue_edit
 * remove, when no profile uses it) and no tool touches a GPU. The maintenance tool runs Settings'
 * upkeep; ending another account's unfinished job is the one step that cannot be undone, so that
 * tool alone is marked destructive.
 */
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import type { LibraryItem } from "../../frontend/src/features/library/LibraryCatalogueTable.tsx";
import type { ImportRecord } from "../../frontend/src/features/library/LibraryImportReview.tsx";
import type {
  DownloadState,
  ModelDownload,
  ProfileRow,
  PromptInstruction,
  PromptStyleList,
} from "../../frontend/src/features/library/queries.ts";
import type { Deployment } from "../../frontend/src/features/settings/deployment.ts";
import { usageStatisticsSetting } from "../../shared/usage-statistics.ts";
import { imageMimes } from "../domain/reference-names.ts";
import type { OwnedJob } from "../domain/store.ts";
import type { createUpdateChecker } from "../library/updates.ts";
import { lineDiff } from "../profile/line-diff.ts";
import { promptInstruction } from "../prompt-instructions.ts";
import { mcpJson } from "./media-replies.ts";
import type { registerResultTools } from "./results.ts";

type AdminTools = Pick<Parameters<typeof registerResultTools>[0], "tool" | "server" | "media"> & {
  owner: string;
  resolve(value: string, signal: AbortSignal): Promise<string>;
  signExport(name: string): { url: string; expiresAt: string };
};
type ImportFile = NonNullable<ImportRecord["resources"]>[number];
type ImportResource = Omit<ImportFile, "want"> & {
  downloadId?: string;
  want?: NonNullable<ImportFile["want"]> & { bytes?: number };
};
type Import = Omit<ImportRecord, "grade" | "resources" | "results"> & {
  origin?: string;
  grade?: NonNullable<ImportRecord["grade"]> & { missingFields?: string[] };
  resources?: ImportResource[];
  results?: NonNullable<ImportRecord["results"]> & {
    catalogueKeys?: string[];
    galleryItemId?: string;
  };
};
type ImportResponse = { import: Import | null };
type ImportDownload = ImportResponse & { queued?: number; failures?: string[] };
type LinkImport = Partial<ImportResponse> & {
  title?: string;
  imported?: unknown;
  failed?: unknown[];
};
type CatalogueItem = LibraryItem & Record<string, unknown> & { baseModel?: string };
type CatalogueResponse = { items?: CatalogueItem[] };
type CatalogueUpdates = Awaited<ReturnType<ReturnType<typeof createUpdateChecker>["summary"]>>;
type Version = {
  version: number;
  at?: string;
  by?: string;
  origin?: string;
  aiDrafted?: boolean;
  note?: string;
};
type VersionedText = Version & { text: string };
type DefinitionTarget = "profile" | "guide" | "bindings";
type Definition = {
  text: string;
  hash: string;
  version?: unknown;
  meta?: unknown;
  pack?: unknown;
  bindings?: unknown;
};
type ChangeReply = { hash?: string; version?: unknown; meta?: unknown; warnings?: string[] };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const adminInstructions = () => promptInstruction("chat-admin");

const kinds = [
  "lora",
  "checkpoint",
  "diffusion_model",
  "text_encoder",
  "vae",
  "clip_vision",
] as const;
const maxListed = 50;
const maxImportsListed = 25;
const maxWaitSeconds = 20;
const maxDiffLines = 400;
const busyImport = new Set(["resolving", "downloading"]);
const id = z.string().trim().min(1).max(200);
const key = z
  .string()
  .trim()
  .min(3)
  .max(400)
  .describe("A catalogue key: folder/file, such as loras/glow.safetensors.");

/** RFC 7386 JSON merge patch: objects merge, null removes, anything else replaces. */
function mergePatch(target: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return structuredClone(patch);
  const result =
    target && typeof target === "object" && !Array.isArray(target)
      ? structuredClone(target as Record<string, unknown>)
      : {};
  for (const [name, value] of Object.entries(patch)) {
    if (value === null) delete result[name];
    else result[name] = mergePatch(result[name], value);
  }
  return result;
}

/** A diff as text a chat can read: "- old", "+ new", "  same" and "… n unchanged lines". */
function diffText(before: unknown, after: unknown) {
  const { lines, added, removed } = lineDiff(before, after);
  const shown = lines
    .slice(0, maxDiffLines)
    .map((line) =>
      line.type === "skip"
        ? `… ${line.count} unchanged line${line.count === 1 ? "" : "s"}`
        : `${line.type === "add" ? "+" : line.type === "remove" ? "-" : " "} ${line.text}`,
    );
  if (lines.length > maxDiffLines) shown.push(`… ${lines.length - maxDiffLines} more diff lines`);
  return { added, removed, diff: shown.join("\n") };
}

/** An import as chat sees it: its grade, reasons and every file with its status. */
function importView(record: Import | null | undefined) {
  if (!record) return null;
  const files = (record.resources || []).map((resource) => ({
    name: resource.want?.file || resource.name,
    folder: resource.want?.folder || "",
    role: resource.role,
    status: resource.status,
    ...(resource.want?.bytes ? { bytes: resource.want.bytes } : {}),
    ...(resource.optional ? { optional: true } : {}),
    ...(resource.unavailable
      ? {
          unavailable: resource.unavailable.reason,
          note: resource.unavailable.note || resource.note || "",
        }
      : {}),
    ...(resource.substitute
      ? {
          substitute: resource.substitute.file,
          substitute_reason: resource.substitute.reason,
          accepted: Boolean(resource.accepted),
        }
      : {}),
    ...(resource.downloadable ? { downloadable: true } : {}),
    ...(resource.downloadId ? { download_id: resource.downloadId } : {}),
    ...(resource.progress ? { progress: resource.progress } : {}),
    ...(resource.downloadError ? { error: resource.downloadError } : {}),
  }));
  const missing = files.filter(
    (file) =>
      !file.optional && ["missing", "unavailable", "unsupported", "conflict"].includes(file.status),
  );
  return {
    id: record.id,
    title: record.title || record.input?.url || "",
    kind: record.input?.kind,
    origin: record.origin || "ui",
    state: record.state,
    ...(record.audit ? { status: record.audit } : {}),
    ...(record.stale ? { stale: true } : {}),
    created_at: record.createdAt,
    ...(record.input?.url ? { url: record.input.url } : {}),
    grade: record.grade?.value || "partial",
    reasons: record.grade?.reasons || [],
    ...(record.grade?.missingFields?.length ? { missing_fields: record.grade.missingFields } : {}),
    missing: missing.map((file) => file.name),
    files,
    ...(record.baseModel ? { base_model: record.baseModel } : {}),
    ...(record.links && Object.keys(record.links).length ? { links: record.links } : {}),
    ...(record.results &&
    (record.results.catalogueKeys?.length ||
      record.results.profileId ||
      record.results.galleryItemId)
      ? { results: record.results }
      : {}),
    ...(record.warnings?.length ? { warnings: record.warnings } : {}),
    ...(record.error ? { error: record.error } : {}),
  };
}

/** Whether a Library entry has every word of `query` in its key, title, base model, triggers or families. */
const matching = (query: string | undefined) => {
  const words = String(query || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return (item: CatalogueItem) => {
    const text = [
      item.key,
      item.title,
      item.baseModel,
      ...(item.triggers || []),
      ...(item.families || []),
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  };
};

const importRow = (record: Import) => {
  const view = importView(record)!;
  return {
    id: view.id,
    title: view.title,
    kind: view.kind,
    origin: view.origin,
    state: view.state,
    ...(view.status ? { status: view.status } : {}),
    grade: view.grade,
    missing: view.missing.length,
    created_at: view.created_at,
  };
};

const itemFields = [
  "key",
  "title",
  "kind",
  "installed",
  "version",
  "baseModel",
  "families",
  "role",
  "triggers",
  "strength",
  "uncensored",
  "links",
  "origin",
  "source",
  "aiDrafted",
  "note",
  "update",
];
const itemView = (item: CatalogueItem, { full = false } = {}) => ({
  ...Object.fromEntries(
    itemFields
      .filter((field) => item[field] !== undefined && item[field] !== "")
      .map((field) => [field, item[field]]),
  ),
  ...(full && item.description ? { description: item.description } : {}),
});

const downloadFields = [
  "id",
  "file",
  "folder",
  "label",
  "status",
  "receivedBytes",
  "totalBytes",
  "error",
] as const;
const downloadView = (entry: ModelDownload | null | undefined) =>
  entry
    ? Object.fromEntries(
        downloadFields
          .filter((field) => entry[field] !== undefined && entry[field] !== "")
          .map((field) => [field, entry[field]]),
      )
    : null;

/**
 * Registers the admin tools. `tool` is mcp.ts's helper; `media` its McpMedia (which calls Studio as
 * the owner); `resolve(value)` turns a result ref into its job id; `signExport(name)`
 * signs a download link for an export bundle.
 */
export function registerAdminTools({
  tool,
  server,
  media,
  owner,
  resolve,
  signExport,
}: AdminTools) {
  const api = <Response extends object = Record<string, unknown>>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    route: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<Response> => media.request(method, route, body, owner, { signal });
  /** Image imports and update checks answer 404 on a Studio without them (an older release behind the gateway). */
  const later =
    (what: string) =>
    (error: unknown): never => {
      throw /HTTP 404\)/.test(messageOf(error))
        ? new Error(`${what} aren't available in this Studio yet.`)
        : error;
    };
  const dataUrl = (content: Uint8Array, mime: string) =>
    `data:${mime};base64,${Buffer.from(content).toString("base64")}`;

  tool(
    server,
    "prompting",
    "manage prompting",
    "Read Library Instructions and Templates, or edit them on explicit request. Edit and revert need base_hash from get. Templates edit replaces the full ordered list. draft marks templates AI-Drafted until approved. defaults adopts the current instructions as site defaults.",
    {
      target: z.enum(["instructions", "templates"]),
      action: z.enum(["list", "get", "history", "edit", "revert", "approve", "defaults"]),
      id: id.optional(),
      text: z.string().optional(),
      styles: z.array(z.record(z.string(), z.unknown())).optional(),
      version: z.number().int().positive().optional(),
      base_hash: z.string().optional(),
      draft: z.boolean().optional(),
    },
    async ({ target, action, id: name, text, styles, version, base_hash, draft }, signal) => {
      if (version && action !== "get" && action !== "revert")
        throw new Error("version is for get or revert.");
      if (name && (target === "templates" || action === "list" || action === "defaults"))
        throw new Error("id selects an individual instruction.");
      if ((styles || draft !== undefined) && (target !== "templates" || action !== "edit"))
        throw new Error("styles and draft are for editing Templates.");
      if (text !== undefined && (target !== "instructions" || action !== "edit"))
        throw new Error("text is for editing an instruction.");
      if ((action === "edit" || action === "revert") && !base_hash)
        throw new Error("Pass base_hash from get.");
      if (action === "revert" && !version) throw new Error("Pass a saved version.");
      if (target === "templates") {
        const base = "/api/profiles/prompt-styles";
        if (action === "defaults") throw new Error("Only Instructions have site defaults.");
        if (action === "history")
          return mcpJson(await api("GET", `${base}/versions`, undefined, signal));
        if (action === "approve") return mcpJson(await api("POST", `${base}/approve`, {}, signal));
        if (action === "revert")
          return mcpJson(
            await api("POST", `${base}/revert`, { version, baseHash: base_hash }, signal),
          );
        if (action === "edit") {
          if (!styles)
            throw new Error("Pass the full ordered styles list from get with your edits.");
          return mcpJson(await api("PUT", base, { styles, baseHash: base_hash, draft }, signal));
        }
        if (version)
          return mcpJson(await api("GET", `${base}/versions/${version}`, undefined, signal));
        const current = await api<PromptStyleList>("GET", base, undefined, signal);
        return mcpJson(
          action === "list"
            ? {
                ...current,
                styles: current.styles.map(({ instruction, ...info }) => info),
              }
            : current,
        );
      }

      const base = "/api/profiles/prompt-instructions";
      if (action === "approve") throw new Error("Only draft Templates need approval.");
      if (action === "defaults") return mcpJson(await api("POST", `${base}/defaults`, {}, signal));
      if (action === "list" || action === "get") {
        const { instructions } = await api<{ instructions: PromptInstruction[] }>(
          "GET",
          base,
          undefined,
          signal,
        );
        if (action === "list")
          return mcpJson({ instructions: instructions.map(({ text, initial, ...info }) => info) });
        const entry = instructions.find(({ id }) => id === name);
        if (!entry) throw new Error("Pass an instruction ID from list.");
        if (!version) return mcpJson(entry);
      }
      if (!name) throw new Error("Pass an instruction ID from list.");
      const route = `${base}/${encodeURIComponent(name)}`;
      if (action === "history" || action === "revert" || (action === "get" && version)) {
        const history = await api<{ versions: VersionedText[] }>(
          "GET",
          `${route}/history`,
          undefined,
          signal,
        );
        if (action === "history") return mcpJson(history);
        const saved = history.versions.find((entry) => entry.version === version);
        if (!saved) throw new Error("Choose a saved version from history.");
        if (action === "get") return mcpJson(saved);
        text = saved.text;
      }
      if (!text) throw new Error("Pass the complete instruction including its placeholders.");
      return mcpJson(await api("PUT", route, { text, baseHash: base_hash }, signal));
    },
  );

  tool(
    server,
    "library",
    "library",
    "Search or read Studio's LoRAs and models with provenance (source, origin, version, triggers, strength, links). view installed (default), catalogue (catalogued, installed or not) or updates (available updates). get with key returns one entry in full.",
    {
      action: z.enum(["search", "get"]).default("search"),
      query: z.string().trim().max(200).optional(),
      key: key.optional(),
      kind: z.enum(kinds).optional(),
      view: z.enum(["installed", "catalogue", "updates"]).default("installed"),
      limit: z.number().int().min(1).max(maxListed).default(20),
    },
    async ({ action, query, key: wanted, kind, view, limit }, signal) => {
      const { items = [] } = await api<CatalogueResponse>(
        "GET",
        "/api/library/items",
        undefined,
        signal,
      );
      if (action === "get") {
        if (!wanted) throw new Error("Pass key (folder/file) to get one entry.");
        const item = items.find((entry) => entry.key === wanted);
        if (!item)
          throw new Error(
            `${wanted} isn't installed or catalogued. Search with query to find its key.`,
          );
        return mcpJson({ item: itemView(item, { full: true }) });
      }
      let listed = items;
      if (view === "updates") {
        const updates = await api<CatalogueUpdates>(
          "GET",
          "/api/library/updates",
          undefined,
          signal,
        ).catch(later("Update checks"));
        listed = items.flatMap((item) => {
          const update = updates.byEntry?.[item.key];
          return update?.state === "available" ? [{ ...item, update }] : [];
        });
      } else
        listed = items.filter((item) =>
          view === "installed" ? item.installed : Boolean(item.origin || item.source),
        );
      if (kind) listed = listed.filter((item) => item.kind === kind);
      listed = listed.filter(matching(query));
      return mcpJson({
        view,
        total: listed.length,
        items: listed.slice(0, limit).map((item) => itemView(item)),
      });
    },
    { readOnlyHint: true },
  );

  tool(
    server,
    "lookup",
    "look up a model",
    'Look up a Civitai model or Hugging Face link without importing it: its versions and files with availability (paid, early access and restricted files never download), licence, whether each file is installed and which profiles fit. For LoRAs, unverifiedProfiles lists possible matches without a confirmed adapter target. query searches Civitai by name instead, narrowed by type (lora or checkpoint) and base_model (Civitai\'s name, such as "Flux.1 D" or "SDXL 1.0"); each version\'s links.civitaiCom is the url import takes.',
    {
      url: z.string().trim().url().max(2000).optional(),
      query: z.string().trim().min(2).max(120).optional(),
      type: z.enum(["lora", "checkpoint"]).optional(),
      base_model: z.string().trim().min(1).max(80).optional(),
    },
    async ({ url, query, type, base_model }, signal) => {
      if (Boolean(url) === Boolean(query)) throw new Error("Pass url or query, not both.");
      if (url && (type || base_model)) throw new Error("type and base_model narrow a query.");
      const { lookup } = await api(
        "POST",
        "/api/library/lookup",
        url ? { url } : { query, type, baseModel: base_model },
        signal,
      );
      return mcpJson(lookup);
    },
    { readOnlyHint: true },
  );

  /** One import read again, waiting at most `seconds` once while it resolves or downloads. */
  const readImport = async (wanted: string, seconds: number, signal: AbortSignal) => {
    const read = async () =>
      (
        await api<ImportResponse>(
          "GET",
          `/api/library/imports/${encodeURIComponent(wanted)}`,
          undefined,
          signal,
        )
      ).import;
    const deadline = Date.now() + seconds * 1000;
    let record = await read();
    while (record && busyImport.has(record.state) && Date.now() < deadline && !signal?.aborted) {
      await delay(Math.min(2000, deadline - Date.now()), undefined, { signal }).catch(() => {});
      record = await read();
    }
    return record;
  };

  tool(
    server,
    "import",
    "import from a link",
    `Import from a link or an image when the user asks, as the gallery's Import › From URL and Library › Imports do. url: a Civitai image or model link or a Hugging Face link starts a Library import and returns its status (ready, substitute, needs-files, failed or busy), grade with reasons and missing files; a Reddit post or a direct image or video link saves to the user's uploads instead. upload_id or job_id imports an image's recipe. install: true also queues the import's missing files when the user asks to install or download it; otherwise nothing downloads. wait_seconds (at most ${maxWaitSeconds}) waits once for it to resolve or download; never poll. describe has the vision model describe an image without settings.`,
    {
      url: z.string().trim().url().max(2000).optional(),
      upload_id: id.optional(),
      job_id: id.optional().describe("A result ref or job_id."),
      output_index: z.number().int().min(0).max(999).default(0),
      describe: z.boolean().default(false),
      install: z.boolean().default(false),
      wait_seconds: z.number().int().min(0).max(maxWaitSeconds).default(0),
    },
    async ({ url, upload_id, job_id, output_index, describe, install, wait_seconds }, signal) => {
      if ([url, upload_id, job_id].filter(Boolean).length !== 1)
        throw new Error("Pass one of url, upload_id or job_id.");
      if (url && describe) throw new Error("describe is for images: pass upload_id or job_id.");
      if (install && !url) throw new Error("install is for a Civitai or Hugging Face url.");
      let record: Import | null;
      if (url) {
        const saved = await api<LinkImport>("POST", "/api/gallery/import/link", { url }, signal);
        if (!saved.import)
          return mcpJson({
            ...(saved.title ? { title: saved.title } : {}),
            imported: saved.imported,
            ...(saved.failed?.length ? { failed: saved.failed } : {}),
            note: `Saved as uploads${install ? ", with no model files to install" : ""}; call search with uploads to find them.`,
          });
        record = saved.import;
      } else {
        let image: string;
        let name: string;
        if (upload_id) {
          media.own(owner, upload_id, "assets");
          const { content, mime } = await media.callMedia(
            "GET",
            `/api/reference-assets/${encodeURIComponent(upload_id)}/media`,
            undefined,
            owner,
            { signal },
          );
          image = dataUrl(content, mime);
          name = "chat-upload";
        } else {
          const jobId = await resolve(job_id!, signal);
          const result = await media.download(owner, jobId, output_index);
          if (!imageMimes.includes(result.mime)) throw new Error("Only images can be imported.");
          image = dataUrl(result.content, result.mime);
          name = `result-${jobId}`;
        }
        ({ import: record } = await api<ImportResponse>(
          "POST",
          "/api/library/imports/image",
          { image, name },
          signal,
        ).catch(later("Image imports")));
        if (describe && record?.id)
          ({ import: record } = await api<ImportResponse>(
            "POST",
            `/api/library/imports/${encodeURIComponent(record.id)}/describe`,
            {},
            signal,
          ).catch(later("Described imports")));
      }
      let queued: Pick<ImportDownload, "queued" | "failures"> | undefined;
      if (install && record?.id) {
        const result = await api<ImportDownload>(
          "POST",
          `/api/library/imports/${encodeURIComponent(record.id)}/download`,
          {},
          signal,
        );
        record = result.import;
        queued = { queued: result.queued, failures: result.failures };
      }
      if (wait_seconds && record?.id) record = await readImport(record.id, wait_seconds, signal);
      return mcpJson({
        import: importView(record),
        ...(queued ? { queued: queued.queued } : {}),
        ...(queued?.failures?.length ? { failures: queued.failures } : {}),
        note: queued
          ? "Shown in Library › Imports; imports with this id, or downloads status with this import_id, follows the files."
          : "Shown in Library › Imports. Call downloads start with this import_id to fetch the missing files when the user asks.",
      });
    },
  );

  tool(
    server,
    "imports",
    "library imports",
    `Library › Imports, when the user asks: read the history (newest first, with status, grade and missing count) or one import by id with its files checked; wait_seconds (at most ${maxWaitSeconds}) waits once for a resolving or downloading import, never poll. download_missing queues every import's missing files, or one import's with id. accept keeps a file's substitute (id and index, from its files) and reject drops it for the exact file, which then needs downloading. clear_stale removes every failed import and every one waiting on a file no provider gives; remove removes one import record (id). Downloaded files stay.`,
    {
      action: z
        .enum(["read", "download_missing", "accept", "reject", "clear_stale", "remove"])
        .default("read"),
      id: id.optional(),
      index: z.number().int().min(0).max(999).optional(),
      wait_seconds: z.number().int().min(0).max(maxWaitSeconds).default(0),
    },
    async ({ action, id: wanted, index, wait_seconds }, signal) => {
      if (action === "clear_stale")
        return mcpJson(await api("POST", "/api/library/imports/clear-stale", {}, signal));
      if (action === "download_missing") {
        if (!wanted)
          return mcpJson(await api("POST", "/api/library/imports/download-missing", {}, signal));
        const result = await api<ImportDownload>(
          "POST",
          `/api/library/imports/${encodeURIComponent(wanted)}/download`,
          {},
          signal,
        );
        return mcpJson({
          queued: result.queued,
          ...(result.failures?.length ? { failures: result.failures } : {}),
          import: importView(result.import),
        });
      }
      if (action === "accept" || action === "reject") {
        if (!wanted || index === undefined)
          throw new Error("Pass id and index: the import and its substituted file.");
        const { import: record } = await api<ImportResponse>(
          "POST",
          `/api/library/imports/${encodeURIComponent(wanted)}/substitute`,
          { index, accept: action === "accept" },
          signal,
        );
        return mcpJson({ import: importView(record) });
      }
      if (action === "remove") {
        if (!wanted) throw new Error("Pass id: the import to remove.");
        await api(
          "DELETE",
          `/api/library/imports/${encodeURIComponent(wanted)}`,
          undefined,
          signal,
        );
        return mcpJson({ removed: wanted, note: "Its downloaded files stay." });
      }
      if (!wanted) {
        const { imports = [] } = await api<{ imports?: Import[] }>(
          "GET",
          "/api/library/imports",
          undefined,
          signal,
        );
        return mcpJson({
          total: imports.length,
          imports: imports.slice(0, maxImportsListed).map(importRow),
        });
      }
      return mcpJson({ import: importView(await readImport(wanted, wait_seconds, signal)) });
    },
  );

  tool(
    server,
    "downloads",
    "model downloads",
    "Model downloads through the worker model API, only when asked. start with import_id queues the import's missing files (indices picks files); start or retry with source queues a download id from lookup, imports or status. status lists running, queued and recent downloads (import_id narrows to its files). cancel stops one download; its partial file stays and start resumes it. Paid, early-access and restricted files never download.",
    {
      action: z.enum(["start", "status", "retry", "cancel"]),
      import_id: id.optional(),
      indices: z.array(z.number().int().min(0).max(999)).max(64).optional(),
      source: z
        .string()
        .trim()
        .min(1)
        .max(600)
        .optional()
        .describe(
          "A download id, such as civitai:<version>:<file> or hf:<repo>:<revision>:<path>.",
        ),
    },
    async ({ action, import_id, indices, source }, signal) => {
      const state = async () => {
        const current = await api<DownloadState & { backend?: unknown }>(
          "GET",
          "/api/models/downloads",
          undefined,
          signal,
        );
        const all = [current.active, ...(current.queued || []), ...(current.recent || [])].filter(
          (entry) => entry != null,
        );
        let ids: Set<string> | null = null;
        if (import_id) {
          const { import: record } = await api<ImportResponse>(
            "GET",
            `/api/library/imports/${encodeURIComponent(import_id)}`,
            undefined,
            signal,
          );
          ids = new Set(
            (record?.resources || [])
              .map((resource) => resource.downloadId)
              .filter((id): id is string => Boolean(id)),
          );
        }
        const keep = (entry: ModelDownload | null | undefined) =>
          !ids || (entry && ids.has(entry.id));
        return {
          storage: current.backend,
          active: keep(current.active) ? downloadView(current.active) : null,
          queued: (current.queued || []).filter(keep).map(downloadView),
          recent: (current.recent || []).filter(keep).slice(0, 12).map(downloadView),
          ...(ids && !all.some(keep) ? { note: "This import has no download yet." } : {}),
        };
      };
      if (action === "status") return mcpJson(await state());
      if (action === "cancel") {
        if (!source) throw new Error("Pass source: the download id to cancel (from status).");
        await api("POST", "/api/models/downloads/cancel", { id: source }, signal);
        return mcpJson({
          cancelled: source,
          note: "Stopped. Its partial file stays; start resumes it.",
          ...(await state()),
        });
      }
      if (import_id && !source) {
        const result = await api<ImportDownload>(
          "POST",
          `/api/library/imports/${encodeURIComponent(import_id)}/download`,
          indices ? { indices } : {},
          signal,
        );
        return mcpJson({
          queued: result.queued,
          ...(result.failures?.length ? { failures: result.failures } : {}),
          import: importView(result.import),
        });
      }
      if (!source)
        throw new Error("Pass import_id (its missing files) or source (one download id).");
      const result = await api<{ download?: ModelDownload; queued?: ModelDownload[] }>(
        "POST",
        "/api/models/downloads",
        { id: source },
        signal,
      );
      return mcpJson({
        download: downloadView(result.download),
        queued: (result.queued || []).map(downloadView),
      });
    },
  );

  tool(
    server,
    "updates",
    "library updates",
    'Updates for catalogued LoRAs and models from Civitai or Hugging Face, only when asked. list shows the last check, check checks now (keys or query narrows it), apply downloads the new file of each key under its own name (alternative picks the free version offered). query names entries as Library search does ("glow lora"). The old file stays until the new one verifies and nothing uses it. Never applies on its own.',
    {
      action: z.enum(["list", "check", "apply"]).default("list"),
      keys: z.array(key).max(50).optional(),
      query: z.string().trim().min(1).max(200).optional(),
      alternative: z.boolean().default(false),
    },
    async ({ action, keys: named, query, alternative }, signal) => {
      let keys = named;
      if (query) {
        const { items = [] } = await api<CatalogueResponse>(
          "GET",
          "/api/library/items",
          undefined,
          signal,
        );
        const found = items.filter((item) => item.origin || item.source).filter(matching(query));
        if (!found.length) throw new Error(`No catalogued entry matches “${query}”.`);
        keys = [...new Set([...(named || []), ...found.slice(0, 50).map((item) => item.key)])];
      }
      const unavailable = later("Update checks");
      const summary = (state: CatalogueUpdates) => ({
        checked_at: state.checkedAt || null,
        available: state.available || 0,
        updates: Object.entries(state.byEntry || {})
          .filter(([name, update]) => (query ? keys?.includes(name) : update?.state !== "current"))
          .map(([name, update]) => ({ key: name, ...update }))
          .slice(0, maxListed),
      });
      if (action === "list")
        return mcpJson(
          summary(
            await api<CatalogueUpdates>("GET", "/api/library/updates", undefined, signal).catch(
              unavailable,
            ),
          ),
        );
      if (action === "check")
        return mcpJson(
          summary(
            await api<CatalogueUpdates>(
              "POST",
              "/api/library/updates/check",
              keys ? { keys } : {},
              signal,
            ).catch(unavailable),
          ),
        );
      if (!keys?.length) throw new Error("Pass keys: the entries to update (from list).");
      const applied = [];
      for (const name of keys) {
        try {
          applied.push({
            key: name,
            ...(
              await api<{ applied?: Record<string, unknown> }>(
                "POST",
                "/api/library/updates/apply",
                { key: name, alternative },
                signal,
              ).catch(unavailable)
            ).applied,
          });
        } catch (error) {
          applied.push({ key: name, error: messageOf(error) });
        }
      }
      return mcpJson({ applied });
    },
  );

  const strength = z
    .object({
      default: z.number().finite().optional(),
      min: z.number().finite().optional(),
      max: z.number().finite().optional(),
      step: z.number().finite().positive().optional(),
    })
    .strict();
  const links = z
    .object({
      civitaiCom: z.string().url().optional(),
      civitaiRed: z.string().url().optional(),
      hf: z.string().url().optional(),
    })
    .strict();
  tool(
    server,
    "catalogue_edit",
    "edit catalogue entry",
    "Change one catalogue entry when the user asks: title, triggers, strength {default, min, max, step} (the whole range: a part left out is cleared), uncensored, hidden (left out of pickers, chats and Dream), links or notes; null clears a field's edit. action edit applies patch and returns the new entry and the previous values; undo reverts its newest change. remove deletes the entry and its installed file when no profile uses it, taking a LoRA out of every account's stacks and presets first, only when the user asks; while ComfyUI is parked an installed file stays (fileRemoved says whether it went, note why); undo brings the entry back (download the file again). Recorded as from chat.",
    {
      action: z.enum(["edit", "undo", "remove"]),
      key,
      patch: z
        .object({
          title: z.string().max(300).nullable().optional(),
          triggers: z.array(z.string().max(80)).max(30).nullable().optional(),
          strength: strength.nullable().optional(),
          uncensored: z.boolean().nullable().optional(),
          hidden: z.literal(true).nullable().optional(),
          links: links.nullable().optional(),
          notes: z.string().max(500).nullable().optional(),
        })
        .strict()
        .optional(),
    },
    async ({ action, key: target, patch }, signal) => {
      if ((action === "edit") !== Boolean(patch))
        throw new Error("Pass patch (the fields to change) with edit, and only with edit.");
      if (action !== "edit")
        return mcpJson(
          await api("POST", `/api/library/catalogue/${action}`, { key: target }, signal),
        );
      if (!Object.keys(patch!).length) throw new Error("patch names no field to change.");
      const saved = await api("PATCH", "/api/library/catalogue", { key: target, patch }, signal);
      return mcpJson({
        key: saved.key,
        entry: saved.entry,
        previous: saved.previous,
        note: "Call catalogue_edit with action undo to revert this change.",
      });
    },
  );

  // Guide bindings are one versioned document, so they take no id.
  const baseOf = (target: DefinitionTarget, name?: string) =>
    target === "bindings"
      ? "/api/profiles/guide-bindings"
      : target === "guide"
        ? `/api/profiles/guides/${encodeURIComponent(name!)}`
        : `/api/profiles/editable/${encodeURIComponent(name!)}`;
  const versionsOf = async (
    target: DefinitionTarget,
    name: string | undefined,
    signal: AbortSignal,
  ) =>
    (
      await api<{ versions?: Version[] }>(
        "GET",
        `${baseOf(target, name)}/versions`,
        undefined,
        signal,
      )
    ).versions || [];
  const versionText = async (
    target: DefinitionTarget,
    name: string | undefined,
    n: number,
    signal: AbortSignal,
  ) => {
    const { version } = await api<{ version: Pick<Definition, "text" | "pack" | "bindings"> }>(
      "GET",
      `${baseOf(target, name)}/versions/${n}`,
      undefined,
      signal,
    );
    return target === "profile"
      ? version.text
      : `${JSON.stringify(target === "guide" ? version.pack : version.bindings, null, 2)}\n`;
  };
  const current = async (
    target: DefinitionTarget,
    name: string | undefined,
    signal: AbortSignal,
  ) => {
    const now = await api<Definition>("GET", baseOf(target, name), undefined, signal);
    if (target === "profile")
      return { id: name, text: now.text, hash: now.hash, meta: now.version };
    const value = target === "guide" ? now.pack : now.bindings;
    return {
      id: name,
      text: `${JSON.stringify(value, null, 2)}\n`,
      value,
      hash: now.hash,
      meta: now.meta,
    };
  };
  const versionRow = ({ version, at, by, origin, aiDrafted, note }: Version) => ({
    version,
    at,
    by,
    origin,
    ...(aiDrafted ? { aiDrafted: true } : {}),
    ...(note ? { note } : {}),
  });

  tool(
    server,
    "profiles",
    "profiles & guides",
    "Read Studio's model profiles and prompting guides. list lists them with name, version, origin and AI-Drafted state; get returns one's text, hash (pass it as base_hash to profile_edit) and recent versions, or an older version with version; diff compares version (default: the one before) with the current text. target is profile (default), guide (a pack) or bindings: the family map (families.<family>.<kind>: the pack every profile of that family gets by default), which pack, variant and mode a profile (custom:<id>) uses instead, the variants and each profile's negatives, one document without an id.",
    {
      action: z.enum(["list", "get", "diff"]).default("list"),
      target: z.enum(["profile", "guide", "bindings"]).default("profile"),
      id: z.string().trim().min(1).max(120).optional(),
      version: z.number().int().min(1).optional(),
    },
    async ({ action, target, id: name, version }, signal) => {
      if (target === "bindings" && action === "list") action = "get";
      if (action === "list") {
        if (target === "guide")
          return mcpJson({
            guides: (await api("GET", "/api/profiles/guides", undefined, signal)).packs || [],
          });
        const { profiles = [] } = await api<{
          profiles?: (ProfileRow & { origin?: string; uncensored?: boolean })[];
        }>("GET", "/api/profiles/editable", undefined, signal);
        return mcpJson({
          profiles: profiles.map(
            ({
              id: profileId,
              name: label,
              kind,
              family,
              version: n,
              origin,
              aiDrafted,
              uncensored,
            }) => ({
              id: profileId,
              name: label,
              kind,
              family,
              version: n,
              origin,
              ...(aiDrafted ? { aiDrafted: true } : {}),
              ...(uncensored ? { uncensored: true } : {}),
            }),
          ),
        });
      }
      if (!name && target !== "bindings")
        throw new Error(`Pass id: the ${target} to ${action} (from list).`);
      const now = await current(target, name, signal);
      const versions = await versionsOf(target, name, signal);
      if (action === "get") {
        if (version)
          return mcpJson({
            target,
            id: name,
            version,
            text: await versionText(target, name, version, signal),
            current_hash: now.hash,
            note: "An older version: profile_edit revert restores it as a new version.",
          });
        return mcpJson({
          target,
          id: name,
          hash: now.hash,
          ...(now.meta ? { meta: now.meta } : {}),
          versions: versions.slice(0, 10).map(versionRow),
          text: now.text,
        });
      }
      const latest = versions[0]?.version || 0;
      const against = version || latest - 1;
      if (against < 1) throw new Error("There is no earlier version to compare with.");
      return mcpJson({
        target,
        id: name,
        from: against,
        to: latest || "current",
        ...diffText(await versionText(target, name, against, signal), now.text),
      });
    },
    { readOnlyHint: true },
  );

  tool(
    server,
    "profile_edit",
    "edit profile or guide",
    'Change a profile, guide or the guide bindings when the user asks; every change is a new version recorded as from chat. create takes a new profile id and its whole JSON as text and saves it as AI-Drafted. edit saves text (the whole JSON) or patch (a JSON merge patch; null removes a key, so {"profiles": {"custom:<id>": null}} removes a profile\'s binding and {"families": {"<family>": {"image": "<pack>"}}} sets a family\'s guide); draft saves the same way but marks it AI-Drafted, visible to administrators only until approved; approve clears AI-Drafted; revert restores version as a new version; remove deletes a profile (its versions stay), or a guide no profile or family uses (its versions stay, so revert restores it), only when the user asks to remove it. edit, draft, revert and remove need base_hash from profiles get: a stale one is refused. Profiles are checked like Library › Profiles; warnings come back. bindings takes no id.',
    {
      action: z.enum(["create", "draft", "edit", "approve", "revert", "remove"]),
      target: z.enum(["profile", "guide", "bindings"]).default("profile"),
      id: z.string().trim().min(1).max(120).optional(),
      text: z.string().min(2).max(2000000).optional(),
      patch: z.record(z.string(), z.unknown()).optional(),
      base_hash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      version: z.number().int().min(1).optional(),
    },
    async ({ action, target, id: name, text, patch, base_hash, version }, signal) => {
      if (!name && target !== "bindings") throw new Error(`Pass id: the ${target} to change.`);
      const base = baseOf(target, name);
      const reply = (saved: ChangeReply) =>
        mcpJson({
          target,
          id: name,
          hash: saved.hash,
          ...(saved.version || saved.meta ? { version: saved.version || saved.meta } : {}),
          ...(saved.warnings?.length ? { warnings: saved.warnings } : {}),
        });
      if (action === "create") {
        if (target !== "profile" || !text || patch || base_hash || version)
          throw new Error("Create takes a new profile id and its whole JSON as text.");
        return reply(
          await api<ChangeReply>(
            "POST",
            "/api/profiles/editable",
            { id: name, text, draft: true },
            signal,
          ),
        );
      }
      if (action === "approve") {
        const { meta } = await api("POST", `${base}/approve`, {}, signal);
        return mcpJson({ target, id: name, approved: true, meta });
      }
      if (!base_hash)
        throw new Error(
          "Pass base_hash: the hash from profiles get, so a change made since is never overwritten.",
        );
      if (action === "remove") {
        if (target === "bindings") throw new Error("remove takes a profile or a guide.");
        return mcpJson(await api("POST", `${base}/remove`, { baseHash: base_hash }, signal));
      }
      if (action === "revert") {
        if (!version) throw new Error("Pass version: the version to restore (from profiles get).");
        return reply(
          await api<ChangeReply>(
            "POST",
            `${base}/revert`,
            { version, baseHash: base_hash },
            signal,
          ),
        );
      }
      if (Boolean(text) === Boolean(patch))
        throw new Error("Pass text (the whole JSON) or patch (a JSON merge patch), not both.");
      const draft = action === "draft";
      if (target !== "profile") {
        let value;
        if (patch) {
          const now = await current(target, name, signal);
          if (now.hash !== base_hash)
            throw new Error(
              `This ${target === "guide" ? "guide" : "binding document"} changed since you read it. Call profiles get again, then make the change.`,
            );
          value = mergePatch(now.value, patch);
        } else {
          try {
            value = JSON.parse(text!);
          } catch (error) {
            throw new Error(`text is not valid JSON: ${messageOf(error)}`);
          }
        }
        const field = target === "guide" ? "pack" : "bindings";
        return reply(
          await api<ChangeReply>(
            "PUT",
            base,
            { [field]: value, baseHash: base_hash, draft },
            signal,
          ),
        );
      }
      let next = text;
      if (patch) {
        const now = await current("profile", name, signal);
        if (now.hash !== base_hash)
          throw new Error(
            "This profile changed since you read it. Call profiles get again, then make the change.",
          );
        next = `${JSON.stringify(mergePatch(JSON.parse(now.text), patch), null, 2)}\n`;
      }
      return reply(
        await api<ChangeReply>("PUT", base, { text: next, baseHash: base_hash, draft }, signal),
      );
    },
  );

  tool(
    server,
    "combine_backends",
    "combine backends",
    "Combine a model's Radiance and ComfyUI profiles into one, only when asked. preview lists the pairs it could combine with what differs, and a hash; apply combines selections (radiance and comfyui ids from one preview pair, optionally name and backend, the default backend, radiance unless given) with that hash; both profiles' versions stay. A stale hash is refused: preview again.",
    {
      action: z.enum(["preview", "apply"]).default("preview"),
      hash: z.string().trim().min(1).max(200).optional(),
      selections: z
        .array(
          z.object({
            radiance: id,
            comfyui: id,
            name: z.string().trim().min(1).max(200).optional(),
            backend: z.enum(["radiance", "comfyui"]).optional(),
          }),
        )
        .min(1)
        .optional(),
    },
    async ({ action, hash, selections }, signal) => {
      if (action === "preview")
        return mcpJson(await api("GET", "/api/profiles/backends", undefined, signal));
      if (!hash || !selections)
        throw new Error("Pass hash and selections from combine_backends preview.");
      return mcpJson(
        await api("POST", "/api/profiles/backends/combine", { hash, selections }, signal),
      );
    },
  );

  tool(
    server,
    "export",
    "export profiles",
    "Build the export bundle (profiles, guides, model manifest and EXPORT.json listing origins and unreviewed AI drafts), as Library › Profiles › Download All does, only when asked. Returns a signed download link valid for an hour.",
    {},
    async (_args, signal) => {
      const { headers = {} } = await media.call("GET", "/api/profiles/export", undefined, owner, {
        signal,
      });
      const name = /filename="([^"]+)"/.exec(headers["content-disposition"] || "")?.[1] || "";
      if (!name) throw new Error("Studio didn't name the export bundle.");
      const report = JSON.parse(headers["x-studio-export"] || "{}");
      const link = signExport(name);
      return mcpJson({ file: name, link: link.url, expires_at: link.expiresAt, ...report });
    },
  );

  tool(
    server,
    "placement",
    "model placement",
    "Where model files live: the worker's inventory per folder, free space and whether it is writable (or the local folders); with key, where that one file sits.",
    {
      key: key.optional(),
    },
    async ({ key: target }, signal) =>
      mcpJson(
        (
          await api(
            "GET",
            `/api/library/placement${target ? `?key=${encodeURIComponent(target)}` : ""}`,
            undefined,
            signal,
          )
        ).placement,
      ),
    { readOnlyHint: true },
  );

  tool(
    server,
    "accounts",
    "accounts & groups",
    "Manage accounts and groups as Settings › Users and Groups do, only when asked. list returns accounts, groups, the default group and the profiles a group can grant; save_group creates or replaces a group (group: id, name, generationProfiles, allModels and features, each feature set explicitly since an unsaved one is off); set_default makes group_id the group new accounts start in (\"\" for none); delete_group removes an empty group that isn't the default; set_user moves an ordinary account (account_id) to group_id, sets disabled, or sets role (administrator or user; a new user joins the default group); delete_user removes an account (account_id) with its sessions and MCP token, keeping its gallery files. Neither changes the caller's own account or the last enabled administrator.",
    {
      action: z
        .enum(["list", "save_group", "set_default", "delete_group", "set_user", "delete_user"])
        .default("list"),
      group: z.record(z.string(), z.unknown()).optional(),
      group_id: z.string().trim().max(200).optional(),
      account_id: id.optional(),
      disabled: z.boolean().optional(),
      role: z.enum(["administrator", "user"]).optional(),
    },
    async ({ action, group, group_id, account_id, disabled, role }, signal) => {
      if (action === "list") {
        const { gateway: _gateway, ...admin } = await api(
          "GET",
          "/api/accounts/admin",
          undefined,
          signal,
        );
        return mcpJson(admin);
      }
      if (action === "save_group") {
        if (!group) throw new Error("Pass group: the whole group to save.");
        return mcpJson(await api("POST", "/api/accounts/profiles", group, signal));
      }
      if (action === "set_default") {
        if (group_id === undefined) throw new Error('Pass group_id: the default group, or "".');
        const body = { accessProfileId: group_id };
        return mcpJson(await api("POST", "/api/accounts/default-profile", body, signal));
      }
      if (action === "delete_group") {
        if (!group_id) throw new Error("Pass group_id: the group to delete.");
        const route = `/api/accounts/profiles/${encodeURIComponent(group_id)}`;
        return mcpJson(await api("DELETE", route, undefined, signal));
      }
      if (!account_id) throw new Error("Pass account_id from accounts list.");
      const route = `/api/accounts/users/${encodeURIComponent(account_id)}`;
      if (action === "delete_user") return mcpJson(await api("DELETE", route, undefined, signal));
      const changes = [
        group_id && { accessProfileId: group_id },
        disabled !== undefined && { disabled },
        role && { role },
      ].filter(Boolean);
      if (changes.length !== 1) throw new Error("Pass one of group_id, disabled or role.");
      return mcpJson(await api("PATCH", route, changes[0], signal));
    },
  );

  tool(
    server,
    "maintenance",
    "studio maintenance",
    "Look after the studio as Settings does, only when asked. migrations previews the runtime data migrations (dry run); with apply: true it applies the steps safe while Studio runs and names those that need Studio stopped. unfinished lists every account's unfinished jobs (owner_id, job_id); retry_unfinished ends one and queues it again, delete_unfinished ends it and takes it out of the queue. pause_all holds every account's queue (Dream's too) and resume_all releases it. duplicates previews Merge Duplicate Profiles with a hash; merge_duplicates merges that preview.",
    {
      action: z.enum([
        "migrations",
        "unfinished",
        "retry_unfinished",
        "delete_unfinished",
        "pause_all",
        "resume_all",
        "duplicates",
        "merge_duplicates",
      ]),
      apply: z.boolean().default(false),
      owner_id: id.optional(),
      job_id: id.optional(),
      hash: z.string().trim().min(1).max(200).optional(),
    },
    async ({ action, apply, owner_id, job_id, hash }, signal) => {
      if (apply && action !== "migrations") throw new Error("apply is for migrations.");
      if (action === "migrations")
        return mcpJson(await api("POST", "/api/maintenance/migrations", { apply }, signal));
      if (action === "unfinished") {
        const { jobs = [] } = await api<{ jobs?: OwnedJob[] }>(
          "GET",
          "/api/maintenance/unfinished",
          undefined,
          signal,
        );
        return mcpJson({
          total: jobs.length,
          jobs: jobs.slice(0, maxListed).map((job) => ({
            owner_id: job.ownerId,
            job_id: job.id,
            status: job.status,
            kind: job.input?.kind || "image",
            ...(job.dream ? { dream: true } : {}),
            ...(job.reason ? { reason: job.reason } : {}),
            created_at: job.createdAt,
          })),
        });
      }
      if (action === "retry_unfinished" || action === "delete_unfinished") {
        if (!owner_id || !job_id) throw new Error("Pass owner_id and job_id from unfinished.");
        const route = `/api/maintenance/unfinished/${action === "retry_unfinished" ? "retry" : "delete"}`;
        const { job } = await api<{ job?: Pick<OwnedJob, "id" | "status"> }>(
          "POST",
          route,
          { ownerId: owner_id, id: job_id },
          signal,
        );
        return mcpJson({ owner_id, job_id: job?.id || job_id, status: job?.status });
      }
      if (action === "pause_all" || action === "resume_all")
        return mcpJson(
          await api(
            "POST",
            `/api/queue/${action === "pause_all" ? "pause-all" : "resume-all"}`,
            {},
            signal,
          ),
        );
      if (action === "duplicates")
        return mcpJson(await api("GET", "/api/profiles/duplicates", undefined, signal));
      if (!hash) throw new Error("Pass hash from maintenance duplicates.");
      return mcpJson(await api("POST", "/api/profiles/duplicates/merge", { hash }, signal));
    },
    { destructiveHint: true },
  );

  tool(
    server,
    "settings",
    "studio settings",
    "Read or change Studio-wide settings for everyone, only when asked: Where Work Runs (default models, Dream's sides, starting clip length), the Background AI and Gallery Metadata switches, and Dream Policy. Read first; change each by its key. null returns a value to its default.",
    {
      changes: z
        .array(
          z.object({
            key: z.string().trim().min(1).max(100),
            value: z.union([z.string().max(256), z.number(), z.boolean(), z.null()]),
          }),
        )
        .min(1)
        .max(10)
        .optional()
        .describe("Omit to read."),
    },
    async ({ changes = [] }, signal) => {
      const read = () => api<Deployment>("GET", "/api/settings/deployment", undefined, signal);
      const allowed = new Set(Object.keys(settingsView(await read()).settings));
      const other = changes.find((change) => !allowed.has(change.key));
      if (other) throw new Error(`${other.key} isn't a setting this tool changes. Read first.`);
      for (const change of changes) await api("POST", "/api/settings/deployment", change, signal);
      return mcpJson(settingsView(await read()));
    },
    { destructiveHint: false },
  );
}

/**
 * Studio-wide settings as the settings tool shows them, by key: Where Work Runs, the switches
 * (without Usage Statistics and Taste Updates, which it leaves to Settings) and Dream Policy.
 */
function settingsView({ defaults, catalogue, dream, work }: Deployment) {
  const entry = ({
    value,
    locked,
    bound,
    label,
  }: {
    value: unknown;
    locked?: boolean;
    bound?: number;
    label?: string;
  }) => ({
    ...(label ? { label } : {}),
    value,
    ...(bound !== undefined ? { max: bound } : {}),
    ...(locked ? { locked: true } : {}),
  });
  const models = [defaults.edit, defaults.image, defaults.video, defaults.text].map((setting) => [
    setting.key,
    { ...entry({ ...setting, value: setting.configured || null }), effective: setting.effective },
  ]);
  const switches = catalogue
    .filter(({ key }) => !["STUDIO_TASTE_UPDATES", usageStatisticsSetting].includes(key))
    .map((flag) => [flag.key, entry(flag)]);
  return {
    settings: Object.fromEntries([
      ...models,
      ...Object.values(work).map((setting) => [setting.key, entry(setting)]),
      ...switches,
      ...Object.values(dream).map((setting) => [setting.key, entry(setting)]),
    ]),
    text_models: defaults.textModels,
  };
}
