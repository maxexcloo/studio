/**
 * Library imports as durable job records (design §2.3): one `studio_library_imports` row per
 * import in studio.sqlite, indexed when first read; the 500 newest are kept. A record
 * that was still resolving when Studio stopped is marked failed on the next start (the
 * job-recovery pattern), so nothing waits forever.
 *
 * The engine resolves a link (library/sources.ts), matches its files against what is installed,
 * grades it (library/grade.ts), writes catalogue entries for LoRAs and queues Download Missing
 * through the worker model API (library/downloads.ts → model/downloads.ts → worker-models.ts).
 * Nothing downloads on its own. A checkpoint or diffusion model import drafts a profile and guide
 * (profile/drafts.ts, through the injected `draftProfile`), adding the parts it needs as files.
 *
 * Dropped image files (PNG, WebP, JPEG) are read by image-metadata.ts: their prompt, settings and
 * files become the record's preset and resources, matched by hash first, then by name. An image
 * without metadata is described by the assistant's vision model (graded Partial). A missing file
 * gets the nearest installed stand-in (library/substitutes.ts), marked and lowering the grade,
 * until an administrator accepts it or rejects it for the exact file. Offers (library/offers.ts)
 * are other versions and variants that fit; one is downloaded only when chosen.
 */
import crypto from "node:crypto";

import type { ImportedPreset } from "../civitai/library.ts";
import { imageRecipe, readImageMetadata } from "../image-metadata.ts";
import { currentDataDir } from "../persistence/data-dir.ts";
import { runtimeDatabase } from "../persistence/runtime.ts";
import { logger } from "../runtime/crash-log.ts";
import { catalogueKinds } from "./catalogue.ts";
import type { startLibraryDownload } from "./downloads.ts";
import { gradeImport, presetGrade } from "./grade.ts";
import { type civitaiOffers, type hfOffers, publicOffers } from "./offers.ts";
import type { detectLink, resolveCivitaiModel, resolveHuggingFace } from "./sources.ts";
import type { findSubstitute } from "./substitutes.ts";

type ImportState = "resolving" | "needs-files" | "downloading" | "ready" | "failed" | "cancelled";
type ImportKind = ReturnType<typeof detectLink> | "image-file" | "described";
type ResourceStatus =
  | "installed"
  | "missing"
  | "downloading"
  | "conflict"
  | "unavailable"
  | "unsupported"
  | "substitute";
type Recipe = NonNullable<ReturnType<typeof imageRecipe>>;
type DownloadSpec = Parameters<typeof startLibraryDownload>[0];
type Offer = (ReturnType<typeof civitaiOffers>[number] | ReturnType<typeof hfOffers>[number]) & {
  spec?: DownloadSpec;
  unavailable?: { note?: string };
  taken?: boolean;
};
type Unavailable = NonNullable<ImportedPreset["resources"][number]["unavailable"]>;
type Substitute = NonNullable<ReturnType<typeof findSubstitute>> & { profileId?: string };
type EntryPatch = Record<string, unknown>;
type FileWant = {
  file: string;
  folder: string;
  sha256: string;
  bytes?: number;
  source?: Record<string, unknown>;
};
type ImportResource = {
  name?: string;
  role: string;
  want: FileWant;
  status: ResourceStatus;
  version?: string;
  versionId?: string | number;
  spec?: DownloadSpec | null;
  unavailable?: Unavailable;
  note?: string;
  baseModel?: string;
  supported?: boolean;
  folderGuessed?: boolean;
  localName?: string;
  nameOnly?: boolean;
  accepted?: boolean;
  unverified?: boolean;
  verified?: string;
  profileId?: string;
  substitute?: Substitute;
  exactInstalled?: boolean;
  unsourced?: boolean;
  optional?: boolean;
  offered?: Offer["relation"];
  suggested?: boolean;
  strength?: number | null;
  downloadId?: string;
  downloadError?: string;
  progress?: { receivedBytes: number; totalBytes: number };
};
type ImportRecord = {
  id: string;
  createdAt: string;
  updatedAt?: string;
  by: string;
  origin: string;
  input: {
    kind: ImportKind;
    url?: string;
    presetId?: string;
    fileName?: string;
    format?: string;
    fromId?: string;
  };
  state: ImportState;
  title?: string;
  resources: ImportResource[];
  offers: Offer[];
  grade: ReturnType<typeof gradeImport>;
  results: {
    catalogueKeys: string[];
    galleryItemId?: string;
    profileId?: string;
    guideId?: string;
  };
  warnings?: string[];
  error?: string;
  links?: { civitaiCom?: string; civitaiRed?: string; hf?: string };
  version?: string;
  baseModel?: string;
  modelType?: string;
  uncensored?: boolean | null;
  pendingEntries?: Record<string, EntryPatch | null>;
  entryBase?: EntryPatch;
  sourceText?: string;
  picture?: boolean;
  preset?: {
    prompt: string;
    negative: string;
    settings: Record<string, unknown>;
    warnings: string[];
  };
  recipe?: Pick<Recipe, "source" | "negativeUsed" | "approximate" | "extraProcessing">;
  suggestion?: { profileId: string; profileLabel: string; model: string };
  substituteChoices?: Record<string, "accepted" | "rejected">;
  draft?: unknown;
};
type Download = {
  id: string;
  receivedBytes?: number;
  totalBytes?: number;
  status?: string;
  error?: string;
};
type Person = { by?: string; origin?: string };
type DraftOptions = Pick<Person, "by"> & { index?: number | null };
type EngineOptions = {
  store?: ReturnType<typeof importStore>;
  resolveCivitai(url: string): ReturnType<typeof resolveCivitaiModel>;
  resolveHf(url: string): ReturnType<typeof resolveHuggingFace>;
  detect: typeof detectLink;
  inspect(
    want: FileWant,
    options: { verify: boolean },
  ): Promise<{ status: string; unverified?: boolean }>;
  downloads(): { active?: Download | null; queued?: Download[]; recent?: Download[] };
  startDownload(
    spec: DownloadSpec,
  ): Promise<Pick<Awaited<ReturnType<typeof startLibraryDownload>>, "id" | "status">>;
  catalogue: {
    edit(
      key: string,
      patch: EntryPatch,
      options: { by: string; origin: string; provenance: boolean },
    ): unknown;
  };
  importImage(url: string): Promise<ImportedPreset>;
  resolvePreset(id: string, options: { verify: boolean }): Promise<ImportedPreset | null>;
  matchImage?(item: Recipe["resources"][number]): Promise<Omit<ImportResource, "role" | "status">>;
  substituteFor?(
    resource: ImportResource,
    record: ImportRecord,
  ): Substitute | null | Promise<Substitute | null>;
  profileFor?(file: string): string | Promise<string>;
  pictures?: {
    save(id: string, buffer: Buffer): Promise<unknown>;
    copy(from: string, to: string): Promise<unknown>;
  };
  describe?(input: { id: string }): Promise<{
    prompt: string;
    negative?: string;
    profileId?: string;
    profileLabel?: string;
    model?: string;
    loras?: (string | { name: string; title?: string; strength?: number })[];
  }>;
  vision?(): Promise<{ available: boolean; reason?: string }>;
  draftProfile?: ((record: ImportRecord, options: { by: string; index: number }) => unknown) | null;
  versionSpec?(versionId: string | number): Promise<DownloadSpec>;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const importLimit = 500;
const idPattern = /^imp-[a-z0-9]{6,40}$/;
const states = new Set<ImportState>([
  "resolving",
  "needs-files",
  "downloading",
  "ready",
  "failed",
  "cancelled",
]);
const folders = new Set(Object.keys(catalogueKinds));
const now = () => new Date().toISOString();
/** Imports whose name-and-size matches are being hashed in the background. */
const verifying = new Set<string>();

/** A new record id: time-ordered, never reused. */
export function importId(at = Date.now()) {
  return `imp-${at.toString(36)}${crypto.randomBytes(4).toString("hex")}`;
}

/** The record store over one data folder; the only writer of studio_library_imports. */
export function createImportStore({
  dataDir = currentDataDir(),
  limit = importLimit,
  log = logger,
}: { dataDir?: string; limit?: number; log?: Pick<typeof logger, "warn"> } = {}) {
  const db = runtimeDatabase(dataDir);
  const write = (record: ImportRecord) =>
    db
      .prepare(
        "INSERT INTO studio_library_imports (id, value) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value",
      )
      .run(record.id, JSON.stringify(record));
  const erase = (id: string) =>
    db.prepare("DELETE FROM studio_library_imports WHERE id = ?").run(id);
  let index: Map<string, ImportRecord> | null = null;
  // Each import's failure is logged once: records are saved again while they stay failed.
  const failures = new Map<string, string | undefined>();

  function load() {
    if (index) return index;
    index = new Map();
    for (const { id, value } of db
      .prepare("SELECT id, value FROM studio_library_imports")
      .all() as { id: string; value: string }[]) {
      try {
        const record = JSON.parse(value) as ImportRecord;
        if (record?.id !== id || !states.has(record.state)) continue;
        // Interrupted while resolving: say so instead of resolving forever.
        if (record.state === "resolving") {
          record.state = "failed";
          record.error = "Studio restarted before this import finished. Import the link again.";
          record.updatedAt = now();
          write(record);
        }
        index.set(id, record);
      } catch (error) {
        log.warn?.(`Skipped unreadable import ${id}: ${messageOf(error)}`);
      }
    }
    prune(index);
    return index;
  }

  /** Newest first. */
  const list = () =>
    [...load().values()].sort(
      (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id),
    );

  function prune(index: Map<string, ImportRecord>) {
    const sorted = [...index.values()].sort(
      (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id),
    );
    for (const record of sorted.slice(limit)) {
      index.delete(record.id);
      erase(record.id);
    }
  }

  function put(record: ImportRecord) {
    if (!idPattern.test(record?.id || "")) throw new Error("An import needs a valid id.");
    if (!states.has(record.state)) throw new Error(`Unknown import state ${record.state}.`);
    const index = load();
    record.updatedAt = now();
    write(record);
    if (record.state === "failed" && failures.get(record.id) !== record.error)
      log.warn?.(`Import ${record.id} (${record.input?.kind}) failed: ${record.error}`);
    if (record.state === "failed") failures.set(record.id, record.error);
    else failures.delete(record.id);
    index.set(record.id, record);
    prune(index);
    return record;
  }

  const get = (id: unknown) =>
    idPattern.test(String(id || "")) ? load().get(String(id)) || null : null;
  /** Forgets one record; its downloaded files stay. */
  function remove(id: string) {
    if (!get(id)) return false;
    load().delete(id);
    erase(id);
    return true;
  }
  return {
    list,
    get,
    put,
    remove,
  };
}

const stores = new Map<string, ReturnType<typeof createImportStore>>();
/** The shared store for a data folder. */
export function importStore(options: NonNullable<Parameters<typeof createImportStore>[0]> = {}) {
  const dataDir = options.dataDir || currentDataDir();
  const existing = stores.get(dataDir);
  if (existing) return existing;
  const store = createImportStore({ ...options, dataDir });
  stores.set(dataDir, store);
  return store;
}

/* ---------------------------------------------------------------- Views */

/** Whether Download Missing can fetch a file: missing, with a source it may download. */
const downloadable = (resource: ImportResource) =>
  resource.status === "missing" &&
  Boolean(resource.spec || resource.versionId) &&
  !resource.unavailable;

/**
 * Where an import stands in Library › Imports: failed, busy (resolving or downloading),
 * needs-files, substitute (ready on a stand-in nobody has accepted yet) or ready.
 */
function importAudit(record: ImportRecord) {
  if (record.state === "failed" || record.state === "cancelled") return "failed";
  if (record.state === "resolving" || record.state === "downloading") return "busy";
  if (record.state === "needs-files") return "needs-files";
  return (record.resources || []).some(
    (resource) => !resource.optional && resource.status === "substitute" && !resource.accepted,
  )
    ? "substitute"
    : "ready";
}

/** Failed, or waiting on a file no provider can give: Clear Stale removes it. */
export function staleImport(record: ImportRecord) {
  const audit = importAudit(record);
  return (
    audit === "failed" ||
    (audit === "needs-files" &&
      (record.resources || []).some(
        (resource) =>
          !resource.optional &&
          ["missing", "unavailable", "unsupported"].includes(resource.status) &&
          !downloadable(resource),
      ))
  );
}

/** A record as the browser and MCP see it: no download specs or substitute choices. */
export function publicImport(record: ImportRecord | null) {
  if (!record) return null;
  const {
    pendingEntries: _pending,
    entryBase: _entry,
    sourceText: _source,
    substituteChoices: _choices,
    ...rest
  } = record;
  return {
    ...rest,
    audit: importAudit(record),
    stale: staleImport(record),
    ...(verifying.has(record.id) ? { verifying: true } : {}),
    resources: (record.resources || []).map(({ spec: _spec, ...resource }, index) => ({
      ...resource,
      ...(downloadable(record.resources[index]) ? { downloadable: true } : {}),
    })),
    offers: publicOffers(record.offers || []),
  };
}

/** An installed file matched by name and size against a checksum it hasn't been hashed against yet. */
const unverifiedFile = (resource: ImportResource) =>
  resource.status === "installed" &&
  resource.unverified &&
  Boolean(resource.want?.sha256) &&
  !resource.nameOnly;

/** A file's key in a record's substitute choices, so a rebuilt resource keeps its choice. */
const choiceKey = (resource: ImportResource) =>
  `${resource.want?.folder || ""}/${resource.want?.file || resource.name || ""}`;

/** The import's state from its resources. */
function importState(record: ImportRecord): ImportState {
  if (record.state === "failed" || record.state === "cancelled" || record.state === "resolving")
    return record.state;
  const resources = record.resources || [];
  if (resources.some((resource) => resource.status === "downloading")) return "downloading";
  if (record.input?.kind === "described") return "ready";
  // A recipe or saved image is ready once every file it needs is there, a stand-in included.
  if (record.recipe || record.input?.kind === "civitai-image")
    return resources
      .filter((resource) => !resource.optional)
      .every((resource) => ["installed", "substitute"].includes(resource.status))
      ? "ready"
      : "needs-files";
  const required = resources.filter((resource) => !resource.optional);
  const counted = required.length
    ? required
    : resources.filter((resource) => resource.status === "installed");
  if (counted.length && counted.every((resource) => resource.status === "installed"))
    return "ready";
  return "needs-files";
}

const modelRoles = new Set(["checkpoint", "diffusion_model"]);

/** Grade a model-file import, a dropped image's recipe or an image described by the assistant. */
function gradeRecord(record: ImportRecord): ImportRecord["grade"] {
  const resources = (record.resources || []).map((resource) => ({
    ...resource,
    name: resource.name || resource.want?.file,
  }));
  if (record.input?.kind === "described") {
    // Always Partial: nothing was recorded, so nothing can be matched exactly.
    const notes = [
      record.suggestion?.profileLabel ? `Suggested profile: ${record.suggestion.profileLabel}` : "",
      resources.length
        ? `Suggested LoRAs: ${resources.map((resource) => resource.name).join(", ")}`
        : "",
    ].filter(Boolean);
    return {
      value: "partial",
      reasons: ["Described by AI; no recorded settings", ...notes],
      missingFields: [],
    };
  }
  if (record.recipe) {
    const models = resources.filter(
      (resource) => modelRoles.has(resource.role) && !resource.optional,
    );
    const model = models.find(
      (resource) => resource.status === "installed" || resource.status === "substitute",
    );
    const settings = record.preset?.settings || {};
    return gradeImport({
      resources,
      recipe: {
        ...settings,
        prompt: record.preset?.prompt,
        negative: record.preset?.negative,
        negativeUsed: record.recipe.negativeUsed,
        cfgUsed: true,
      },
      approximate: record.recipe.approximate || [],
      extraProcessing: Boolean(record.recipe.extraProcessing),
      baseModel: {
        required: models.length > 0,
        installed: Boolean(model),
        profile: Boolean(
          model?.status === "substitute"
            ? model.substitute?.profileId || model.profileId
            : model?.profileId,
        ),
      },
    });
  }
  return gradeImport({ resources });
}

const fileTitle = (name: unknown) =>
  String(name || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()!
    .replace(/\.(png|webp|jpe?g)$/i, "")
    .trim()
    .slice(0, 200);

/* --------------------------------------------------------------- Engine */

/**
 * The import engine. Dependencies are injected so tests run without providers or workers:
 *   resolveCivitai(url), resolveHf(url)   library/sources.ts resolvers
 *   inspect(want, {verify})               {status: installed|missing|conflict, unverified?}
 *   downloads()                           model/downloads.ts downloadState()
 *   startDownload(spec)                   library/downloads.ts startLibraryDownload
 *   catalogue                             library/catalogue.ts store (edit)
 *   importImage(url)                      a saved image: the matched preset (preset-routes.ts)
 *   resolvePreset(id, {verify})           a saved image again, matched
 *   matchImage(item)                      a dropped image's recipe resource → {name, version, want, spec?, unavailable?, nameOnly?, unsourced?, note}
 *   substituteFor(resource, record)       the nearest installed stand-in (library/substitutes.ts), or null
 *   profileFor(file)                      the profile id that runs an installed base model, or '' (may be async)
 *   pictures                              {save(id, buffer), copy(from, to)}: the import's own picture
 *   describe({id})                        the vision model's prompt for the import's picture
 *   vision()                              {available, reason}: whether the assistant can read images
 *   draftProfile(record, {by})            optional: drafts a checkpoint's profile and guide in place
 *   versionSpec(versionId)                a saved image's file as a download spec (its Civitai version)
 */
export function createImportEngine({
  store = importStore(),
  resolveCivitai,
  resolveHf,
  detect,
  inspect,
  downloads,
  startDownload,
  catalogue,
  importImage,
  resolvePreset,
  matchImage = async (item) => ({
    name: item.name || item.file,
    want: { file: item.file || "", folder: item.folder || "", sha256: "" },
    unsourced: true,
  }),
  substituteFor = async () => null,
  profileFor = () => "",
  pictures = { save: async () => false, copy: async () => false },
  describe = async () => {
    throw new Error("The prompt assistant isn't set up.");
  },
  vision = async () => ({ available: false, reason: "The prompt assistant isn't set up." }),
  draftProfile = null,
  versionSpec = async () => {
    throw new Error("Saved images can't download their files here.");
  },
}: EngineOptions) {
  /** The download queue's running and finished downloads by id. */
  function queueState() {
    const state = downloads();
    return {
      running: new Map(
        [state.active, ...(state.queued || [])]
          .filter((item): item is Download => Boolean(item))
          .map((item) => [item.id, item]),
      ),
      recent: new Map((state.recent || []).map((item) => [item.id, item])),
    };
  }
  /** Follows a file's download: true while it runs (with progress); its error once it stopped. */
  function followDownload(
    resource: ImportResource,
    { running, recent }: ReturnType<typeof queueState>,
  ) {
    const download = resource.downloadId ? running.get(resource.downloadId) : null;
    if (download) {
      resource.status = "downloading";
      resource.progress = {
        receivedBytes: download.receivedBytes || 0,
        totalBytes: download.totalBytes || resource.want.bytes || 0,
      };
      return true;
    }
    delete resource.progress;
    const finished = resource.downloadId ? recent.get(resource.downloadId) : null;
    if (finished?.status === "failed")
      resource.downloadError = finished.error || "The download stopped.";
    // Downloads live in memory, so one the running Studio has never heard of was cut off by a restart.
    else if (resource.downloadId && !finished)
      resource.downloadError =
        "Studio restarted during this download. Download again to continue from the saved part.";
    return false;
  }
  /** The nearest installed stand-in for a missing file, unless its stand-in was rejected. */
  async function standIn(resource: ImportResource, record: ImportRecord) {
    if (record.substituteChoices?.[choiceKey(resource)] === "rejected") return null;
    const stand = await Promise.resolve(substituteFor(resource, record)).catch(() => null);
    return stand?.file ? stand : null;
  }

  /** Each resource's status from the files and the download queue, then the grade and state. */
  async function refresh(record: ImportRecord, { verify = false } = {}) {
    if (record.state === "failed" || record.state === "resolving") return record;
    const queue = queueState();
    if (record.input.kind === "civitai-image") {
      const previous = new Map(
        (record.resources || []).map((resource) => [choiceKey(resource), resource]),
      );
      const preset = record.input.presetId
        ? await resolvePreset(record.input.presetId, { verify }).catch(() => null)
        : null;
      if (preset) {
        record.title = preset.name || record.title;
        record.preset = {
          prompt: preset.prompt || "",
          negative: preset.negative || "",
          settings: preset.settings || {},
          warnings: preset.warnings || [],
        };
        record.resources = [];
        for (const resource of preset.resources || []) {
          const item: ImportResource = {
            role:
              resource.folder && ["checkpoints", "diffusion_models"].includes(resource.folder)
                ? "checkpoint"
                : catalogueKinds[resource.folder as keyof typeof catalogueKinds] || "model",
            name: resource.name,
            version: resource.version || "",
            ...(resource.folder === "loras" ? { strength: resource.weight ?? null } : {}),
            want: {
              file: resource.file || "",
              folder: resource.folder || "",
              sha256: resource.sha256 || "",
              bytes: resource.bytes || 0,
              source: { provider: "civitai", url: resource.sourceUrl || "" },
            },
            status:
              resource.status === "installed"
                ? "installed"
                : resource.status === "conflict"
                  ? "conflict"
                  : resource.unavailable
                    ? "unavailable"
                    : resource.status === "unsupported"
                      ? "unsupported"
                      : "missing",
            ...(resource.localName ? { localName: resource.localName } : {}),
            ...(resource.profileId ? { profileId: resource.profileId } : {}),
            ...(resource.unavailable ? { unavailable: resource.unavailable } : {}),
            ...(resource.unverified ? { unverified: true } : {}),
            ...(resource.nameOnly ? { nameOnly: true } : {}),
            ...(resource.versionId && resource.supported ? { versionId: resource.versionId } : {}),
            note: resource.note || "",
          };
          const before = previous.get(choiceKey(item));
          if (
            item.status === "installed" &&
            item.want.sha256 &&
            !item.nameOnly &&
            (!item.unverified || before?.verified === item.want.sha256)
          ) {
            delete item.unverified;
            item.verified = item.want.sha256;
          }
          if (item.status !== "installed" && before?.downloadId) {
            item.downloadId = before.downloadId;
            if (followDownload(item, queue)) {
              record.resources.push(item);
              continue;
            }
          }
          // As for a dropped image: a missing file gets the nearest installed stand-in until the exact one is installed.
          if (item.status !== "installed" && item.status !== "conflict") {
            const stand = await standIn(item, record);
            if (stand) {
              item.substitute = stand;
              item.accepted = record.substituteChoices?.[choiceKey(item)] === "accepted";
              item.status = "substitute";
              item.profileId =
                stand.profileId ||
                (modelRoles.has(item.role)
                  ? (await Promise.resolve(profileFor(stand.file)).catch(() => "")) || ""
                  : "");
            }
          }
          record.resources.push(item);
        }
        record.grade = presetGrade({
          ...preset,
          resources: (preset.resources || []).map((resource, at) => ({
            ...resource,
            unverified: record.resources[at].unverified,
            ...(record.resources[at].substitute
              ? {
                  status: "substitute",
                  substitute: record.resources[at].substitute,
                  profileId: record.resources[at].profileId,
                }
              : {}),
          })),
        });
        record.state = importState(record);
      }
      return record;
    }
    for (const resource of record.resources) {
      if (followDownload(resource, queue)) continue;
      // A file hashed once stays verified while its name and size still match.
      const known = Boolean(resource.want.sha256) && resource.verified === resource.want.sha256;
      const found: Awaited<ReturnType<EngineOptions["inspect"]>> = resource.want.file
        ? await inspect(resource.want, { verify: verify && !known }).catch(() => ({
            status: "missing",
          }))
        : { status: "missing" };
      if (found.status !== "installed") delete resource.verified;
      // A stand-in stays in use until it is rejected for the exact file.
      if (resource.substitute) {
        resource.status = "substitute";
        resource.exactInstalled = found.status === "installed";
        resource.accepted = record.substituteChoices?.[choiceKey(resource)] === "accepted";
        continue;
      }
      if (found.status === "installed") {
        resource.status = "installed";
        delete resource.downloadError;
        if (found.unverified && !known) resource.unverified = true;
        else {
          delete resource.unverified;
          if (resource.want.sha256) resource.verified = resource.want.sha256;
        }
        if (modelRoles.has(resource.role))
          resource.profileId =
            (await Promise.resolve(profileFor(resource.want.file)).catch(() => "")) || "";
      } else if (resource.unavailable) resource.status = "unavailable";
      else if (!resource.spec) resource.status = resource.unsourced ? "missing" : "unsupported";
      else resource.status = found.status === "conflict" ? "conflict" : "missing";
      if (
        record.recipe &&
        !resource.optional &&
        resource.status !== "installed" &&
        resource.status !== "conflict"
      ) {
        const stand = await standIn(resource, record);
        if (stand) {
          resource.substitute = stand;
          resource.status = "substitute";
          resource.exactInstalled = false;
          resource.accepted = false;
          if (stand.profileId) resource.profileId = stand.profileId;
          else if (modelRoles.has(resource.role))
            resource.profileId =
              (await Promise.resolve(profileFor(stand.file)).catch(() => "")) || "";
        }
      }
    }
    record.grade = gradeRecord(record);
    record.state = importState(record);
    return record;
  }

  /** Catalogue entries for every LoRA in the import, with the previous values kept for Undo. */
  function writeCatalogue(
    record: ImportRecord,
    entries: { resource: ImportResource; patch?: EntryPatch | null }[],
    by: string,
  ) {
    const keys = [];
    for (const { resource, patch } of entries) {
      if (!patch || resource.want.folder !== "loras" || !resource.want.file) continue;
      const key = `loras/${resource.want.file}`;
      try {
        catalogue.edit(key, patch, {
          by,
          origin: record.origin === "chat" ? "chat" : "import",
          provenance: true,
        });
        keys.push(key);
      } catch (error) {
        record.warnings = [
          ...(record.warnings || []),
          `Couldn't write the catalogue entry for ${resource.want.file}: ${messageOf(error)}`,
        ];
      }
    }
    return keys;
  }

  /** Resolve one link into a new record, written before and after resolving. */
  async function create(url: unknown, { by = "", origin = "ui" }: Person = {}) {
    const kind = detect(url);
    const sourceUrl = String(url).trim();
    const record = store.put({
      id: importId(),
      createdAt: now(),
      by: String(by || ""),
      origin,
      input: { kind, url: sourceUrl },
      state: "resolving",
      title: "",
      resources: [],
      offers: [],
      grade: { value: "partial", reasons: ["Resolving"], missingFields: [] },
      results: { catalogueKeys: [] },
    });
    try {
      if (kind === "civitai-image") {
        const preset = await importImage(sourceUrl);
        Object.assign(record, {
          title: preset.name,
          input: { ...record.input, presetId: preset.id },
          results: { ...record.results, galleryItemId: preset.galleryItemId || "" },
          links: {
            civitaiCom: preset.sourceUrl,
            civitaiRed: String(preset.sourceUrl || "").replace(
              "://civitai.com/",
              "://civitai.red/",
            ),
          },
          baseModel: preset.baseModel || "",
          state: "needs-files",
        } satisfies Partial<ImportRecord>);
        await refresh(record);
        return store.put(record);
      }
      const resolved =
        kind === "civitai-model" ? await resolveCivitai(sourceUrl) : await resolveHf(sourceUrl);
      Object.assign(record, {
        title: resolved.title,
        version: resolved.version || "",
        baseModel: resolved.baseModel || "",
        modelType: resolved.type || "",
        uncensored: resolved.uncensored ?? null,
        links: resolved.links || {},
        resources: resolved.resources.map((resource) => ({ ...resource, status: "missing" })),
        offers: resolved.offers || [],
        state: "needs-files",
        ...("entry" in resolved && resolved.entry ? { entryBase: resolved.entry } : {}),
        ...(resolved.sourceText ? { sourceText: String(resolved.sourceText).slice(0, 12000) } : {}),
      } satisfies Partial<ImportRecord>);
      await refresh(record);
      const entries =
        kind === "civitai-model"
          ? [{ resource: record.resources[0], patch: "entry" in resolved ? resolved.entry : null }]
          : record.resources.map((resource, index) => ({
              resource,
              patch: "entryFor" in resolved ? resolved.entryFor?.(resolved.resources[index]) : null,
            }));
      // A repository's many optional files are catalogued when one is downloaded, not all up front.
      record.results.catalogueKeys = writeCatalogue(
        record,
        entries.filter(({ resource }) => !resource.optional),
        by,
      );
      if (kind !== "civitai-model")
        record.pendingEntries = Object.fromEntries(
          entries
            .filter(({ resource, patch }) => resource.optional && patch)
            .map(({ resource, patch }) => [resource.want.file, patch]),
        );
      if (draftProfile && draftable(record)) await draftInto(record, { by });
      return store.put(record);
    } catch (error) {
      record.state = "failed";
      record.error = messageOf(error) || "Couldn't import that link.";
      record.grade = { value: "partial", reasons: [record.error], missingFields: [] };
      return store.put(record);
    }
  }

  /** The model file a profile could be drafted for: one required checkpoint or diffusion model. */
  const draftTarget = (record: ImportRecord, index: number | null = null) => {
    const models = (record.resources || [])
      .map((resource, at) => ({ resource, at }))
      .filter(({ resource }) => ["checkpoint", "diffusion_model"].includes(resource.role));
    if (index !== null) return models.find(({ at }) => at === index) || null;
    const required = models.filter(({ resource }) => !resource.optional);
    return required.length === 1 ? required[0] : null;
  };
  const draftable = (record: ImportRecord) =>
    ["civitai-model", "hf-file"].includes(record.input.kind) &&
    Boolean(draftTarget(record)) &&
    !record.results?.profileId;

  /** Drafts the profile and guide; a failure is a warning on the record, never a failed import. */
  async function draftInto(
    record: ImportRecord,
    { by = "", index = null, rethrow = false }: DraftOptions & { rethrow?: boolean } = {},
  ) {
    const target = draftTarget(record, index);
    if (!target) throw new Error("Choose the model file to draft a model from.");
    try {
      await draftProfile!(record, { by, index: target.at });
      record.warnings = (record.warnings || []).filter(
        (warning) => !warning.startsWith("No profile drafted"),
      );
    } catch (error) {
      record.warnings = [
        ...(record.warnings || []).filter((warning) => !warning.startsWith("No profile drafted")),
        `No profile drafted: ${messageOf(error)}`,
      ];
      if (rethrow) {
        await refresh(record);
        throw error;
      }
    }
    await refresh(record);
  }

  /** Drafts (or redrafts after a failure) the profile for a checkpoint import, on request. */
  async function draft(id: string, { by = "", index = null }: DraftOptions = {}) {
    const record = store.get(id);
    if (!record) throw new Error("That import is gone. Import the link again.");
    if (!draftProfile) throw new Error("Model drafts are unavailable here.");
    if (record.state === "failed") throw new Error("This import failed. Import the link again.");
    if (record.results?.profileId)
      throw new Error("This import already drafted a model. Review it in Library › Models.");
    try {
      await draftInto(record, { by, index, rethrow: true });
    } finally {
      store.put(record);
    }
    return record;
  }

  /** Queue the missing files (or the chosen ones by index); unavailable files are never queued. */
  async function downloadMissing(
    id: string,
    { indices = null, by = "" }: Pick<Person, "by"> & { indices?: number[] | null } = {},
  ) {
    const record = store.get(id);
    if (!record) throw new Error("That import is gone. Import the link again.");
    await refresh(record);
    const chosen = record.resources.filter((resource, index) =>
      indices ? indices.includes(index) : !resource.optional,
    );
    const queue = chosen.filter(downloadable);
    if (!queue.length)
      throw new Error(
        chosen.some((resource) => resource.unavailable)
          ? "Those files can't be downloaded."
          : "Nothing is missing.",
      );
    const failures = [];
    for (const resource of queue) {
      try {
        const spec = resource.spec || (await versionSpec(resource.versionId!));
        const download = await startDownload(spec);
        resource.downloadId = download?.id || spec.id;
        delete resource.downloadError;
        const pending = record.pendingEntries?.[resource.want.file];
        if (pending) {
          record.results.catalogueKeys = [
            ...new Set([
              ...(record.results.catalogueKeys || []),
              ...writeCatalogue(record, [{ resource, patch: pending }], by),
            ]),
          ];
          delete record.pendingEntries?.[resource.want.file];
        }
      } catch (error) {
        resource.downloadError = messageOf(error);
        failures.push(`${resource.want.file}: ${messageOf(error)}`);
      }
    }
    await refresh(record);
    store.put(record);
    if (failures.length === queue.length) throw new Error(failures[0]);
    return { record, queued: queue.length - failures.length, failures };
  }

  /** Download Missing for every import waiting on a file it can fetch. */
  async function downloadAllMissing({ by = "" } = {}) {
    let queued = 0;
    let imports = 0;
    const failures = [];
    for (const record of store.list()) {
      await refresh(record).catch(() => record);
      if (!record.resources.some((resource) => !resource.optional && downloadable(resource)))
        continue;
      try {
        const result = await downloadMissing(record.id, { by });
        queued += result.queued;
        imports += 1;
        failures.push(...result.failures);
      } catch (error) {
        failures.push(`${record.title || record.id}: ${messageOf(error)}`);
      }
    }
    return { queued, imports, failures };
  }

  /** Change where a Hugging Face file goes before it downloads (its folder was only a guess). */
  async function setFolder(id: string, index: number, folder: string) {
    const record = store.get(id);
    const resource = record?.resources?.[index];
    if (!record || !resource) throw new Error("That file isn't in this import.");
    if (record.input.kind === "civitai-model" || record.input.kind === "civitai-image")
      throw new Error("Civitai files choose their folder on their own.");
    if (!folders.has(folder)) throw new Error("Choose a supported model folder.");
    if (resource.status === "downloading" || resource.status === "installed")
      throw new Error("That file is already on its way.");
    resource.want = { ...resource.want, folder };
    resource.role = catalogueKinds[folder as keyof typeof catalogueKinds];
    resource.folderGuessed = false;
    if (resource.spec) resource.spec = { ...resource.spec, folder };
    await refresh(record);
    return store.put(record);
  }

  /** Every record, newest first, each brought up to date cheaply (names and sizes only). */
  async function list({ limit = 100 } = {}) {
    const records = store.list().slice(0, limit);
    const changed = [];
    for (const record of records) {
      const before = JSON.stringify([
        record.state,
        record.grade,
        record.resources.map((resource) => resource.status),
      ]);
      await refresh(record).catch(() => record);
      if (
        JSON.stringify([
          record.state,
          record.grade,
          record.resources.map((resource) => resource.status),
        ]) !== before
      )
        changed.push(record);
    }
    for (const record of changed) store.put(record);
    for (const record of records) verifyLater(record);
    return records;
  }

  let verifications = Promise.resolve();
  /**
   * Hashes an import's name-and-size matches once, in the background and one import at a time,
   * keeping the result: a large checkpoint takes tens of seconds.
   */
  function verifyLater(record: ImportRecord) {
    if (verifying.has(record.id) || !(record.resources || []).some(unverifiedFile)) return;
    verifying.add(record.id);
    verifications = verifications.then(async () => {
      try {
        const current = store.get(record.id);
        if (current) store.put(await refresh(current, { verify: true }));
      } catch (error) {
        logger.warn?.(`Couldn't verify import ${record.id}: ${messageOf(error)}`);
      } finally {
        verifying.delete(record.id);
      }
    });
  }

  /** One record, brought up to date by name and size; its unverified files are hashed in the background. */
  async function open(id: string) {
    const record = store.get(id);
    if (!record) return null;
    await refresh(record);
    store.put(record);
    verifyLater(record);
    return record;
  }

  /** Prompt, settings and files read from a dropped image; without metadata, the vision model describes it. */
  async function createFromImage({
    data,
    name = "",
    by = "",
    origin = "ui",
  }: Person & { data?: Buffer; name?: string } = {}) {
    if (!Buffer.isBuffer(data)) throw new Error("Drop a PNG, WebP or JPEG image.");
    const metadata = readImageMetadata(data);
    if (!metadata) throw new Error("Drop a PNG, WebP or JPEG image.");
    const recipe = imageRecipe(metadata);
    const record = store.put({
      id: importId(),
      createdAt: now(),
      by: String(by || ""),
      origin,
      input: {
        kind: "image-file",
        fileName: String(name || "").slice(0, 200),
        format: metadata.format,
      },
      state: "resolving",
      title: fileTitle(name) || "Dropped Image",
      resources: [],
      offers: [],
      grade: { value: "partial", reasons: ["Resolving"], missingFields: [] },
      results: { catalogueKeys: [] },
    });
    try {
      record.picture = Boolean(await pictures.save(record.id, data).catch(() => false));
      if (!recipe) {
        const sight = await vision().catch(() => ({
          available: false,
          reason: "The assistant couldn't be reached.",
        }));
        if (!sight.available) {
          record.state = "failed";
          record.error = `This image has no generation metadata. ${sight.reason || "The running text model can't read images."}`;
          record.grade = { value: "partial", reasons: [record.error], missingFields: [] };
          return store.put(record);
        }
        return await describeInto(record);
      }
      record.recipe = {
        source: recipe.source,
        negativeUsed: recipe.negativeUsed,
        approximate: recipe.approximate,
        extraProcessing: recipe.extraProcessing,
      };
      record.preset = {
        prompt: recipe.prompt,
        negative: recipe.negative,
        settings: recipe.settings,
        warnings: recipe.warnings,
      };
      record.warnings = recipe.warnings;
      if (recipe.resources.length > 24)
        throw new Error("This image references too many files to import.");
      for (const item of recipe.resources) {
        const matched = await matchImage(item).catch((error) => ({
          name: item.name || item.file,
          want: { file: item.file || "", folder: item.folder, sha256: "" },
          unsourced: true,
          note: messageOf(error),
        }));
        record.resources.push({
          role: item.role,
          ...(item.role === "lora" ? { strength: item.strength ?? null } : {}),
          ...matched,
          status: "missing",
        });
      }
      record.state = "needs-files";
      await refresh(record);
      return store.put(record);
    } catch (error) {
      record.state = "failed";
      record.error = messageOf(error) || "Couldn't read that image.";
      record.grade = { value: "partial", reasons: [record.error], missingFields: [] };
      return store.put(record);
    }
  }

  /** The vision model's prompt, negative, profile and LoRAs for the record's picture. */
  async function describeInto(record: ImportRecord) {
    try {
      const result = await describe({ id: record.id });
      record.input = { ...record.input, kind: "described" };
      record.preset = {
        prompt: result.prompt,
        negative: result.negative || "",
        settings: {},
        warnings: [],
      };
      record.suggestion = {
        profileId: result.profileId || "",
        profileLabel: result.profileLabel || "",
        model: result.model || "",
      };
      record.resources = (result.loras || []).map((lora) => ({
        role: "lora",
        name: typeof lora === "string" ? lora : lora.title || lora.name,
        want: { file: typeof lora === "string" ? lora : lora.name, folder: "loras", sha256: "" },
        strength: typeof lora === "string" ? null : (lora.strength ?? null),
        suggested: true,
        optional: true,
        unsourced: true,
        note: "Suggested by the assistant",
        status: "missing",
      }));
      delete record.recipe;
      delete record.error;
      record.state = "ready";
      await refresh(record);
      return store.put(record);
    } catch (error) {
      record.state = "failed";
      record.error = `The assistant couldn't describe this image: ${messageOf(error)}`;
      record.grade = { value: "partial", reasons: [record.error], missingFields: [] };
      return store.put(record);
    }
  }

  /** Describe an imported image with the vision model, as a new record beside the original. */
  async function describeImport(id: string, { by = "", origin = "ui" }: Person = {}) {
    const source = store.get(id);
    if (!source?.picture) throw new Error("Only an imported image can be described.");
    const sight = await vision();
    if (!sight.available)
      throw new Error(sight.reason || "The running text model can't read images.");
    const record = store.put({
      id: importId(),
      createdAt: now(),
      by: String(by || ""),
      origin,
      input: { kind: "described", fileName: source.input.fileName || "", fromId: source.id },
      state: "resolving",
      title: source.title,
      resources: [],
      offers: [],
      grade: { value: "partial", reasons: ["Resolving"], missingFields: [] },
      results: { catalogueKeys: [] },
    });
    record.picture = Boolean(await pictures.copy(source.id, record.id).catch(() => false));
    return describeInto(record);
  }

  /**
   * Accept keeps a stand-in for good; Reject drops it for the exact file, which counts as missing
   * until Download Missing installs it (or at once, when it already is).
   */
  async function chooseSubstitute(
    id: string,
    index: number,
    accept: boolean,
    expected?: { file: string; substitute: string } | null,
  ) {
    const record = store.get(id);
    // A refresh can rebuild the files between displaying a substitute and choosing it.
    const resource =
      expected === undefined
        ? record?.resources?.[index]
        : record?.resources?.find(
            (file) =>
              file.substitute &&
              choiceKey(file) === expected?.file &&
              file.substitute.file === expected?.substitute,
          );
    if (!record || !resource?.substitute)
      throw new Error(
        expected === undefined
          ? "That file isn't using a substitute."
          : "The substitute changed. Review it and try again.",
      );
    record.substituteChoices = {
      ...record.substituteChoices,
      [choiceKey(resource)]: accept ? "accepted" : "rejected",
    };
    if (!accept) {
      delete resource.substitute;
      delete resource.exactInstalled;
      delete resource.accepted;
      delete resource.profileId;
    }
    await refresh(record, { verify: !accept });
    return store.put(record);
  }

  /** Download one offered version or variant: it joins the import as an optional file. */
  async function acceptOffer(id: string, index: number, { by = "" } = {}) {
    const record = store.get(id);
    const offer = record?.offers?.[index];
    if (!record || !offer) throw new Error("That offer is gone. Open the import again.");
    const { spec } = offer;
    if (!spec) throw new Error(offer.unavailable?.note || "That file can't be downloaded.");
    let at = record.resources.findIndex((resource) => resource.spec?.id === spec.id);
    if (at < 0) {
      const { url, ...source } = offer.source || {};
      record.resources.push({
        role: catalogueKinds[offer.folder as keyof typeof catalogueKinds] || "model",
        name: record.title || offer.file,
        version: offer.label,
        want: {
          file: offer.file,
          folder: offer.folder,
          sha256: spec.sha256,
          bytes: offer.bytes,
          source: { ...source, url },
        },
        supported: true,
        spec,
        optional: true,
        offered: offer.relation,
        note: `${offer.variant}${offer.baseModel ? ` · ${offer.baseModel}` : ""}`,
        status: "missing",
      });
      at = record.resources.length - 1;
      if (offer.folder === "loras" && record.entryBase && source.provider) {
        const links =
          source.provider === "civitai"
            ? {
                civitaiCom: url,
                civitaiRed: String(url).replace("://civitai.com/", "://civitai.red/"),
              }
            : { hf: url };
        record.pendingEntries = {
          ...record.pendingEntries,
          [offer.file]: {
            ...record.entryBase,
            version: offer.label,
            sha256: spec.sha256,
            ...(offer.bytes ? { bytes: offer.bytes } : {}),
            links,
            source,
          },
        };
      }
      store.put(record);
    }
    offer.taken = true;
    return downloadMissing(id, { indices: [at], by });
  }

  return {
    create,
    createFromImage,
    describeImport,
    chooseSubstitute,
    acceptOffer,
    list,
    open,
    refresh,
    downloadMissing,
    downloadAllMissing,
    setFolder,
    draft,
  };
}
