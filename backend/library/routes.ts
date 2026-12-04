/**
 * The Library's routes (frontend/AGENTS.md › UI Patterns), administrators only:
 *
 *   GET  /api/library/imports                 import history, newest first
 *   POST /api/library/imports {url}           import a Civitai image or model link, or a Hugging Face link
 *   GET  /api/library/imports/:id             one import; its unverified files are hashed in the background
 *   DELETE /api/library/imports/:id           remove one import record (its downloaded files stay)
 *   POST /api/library/imports/clear-stale     remove every failed import, and every one waiting on a file no provider gives: {cleared}
 *   POST /api/library/imports/download-missing  Download Missing for every import: {queued, imports, failures}
 *   POST /api/library/imports/:id/download    Download Missing ({indices} for chosen files)
 *   POST /api/library/imports/:id/folder      {index, folder}: where a Hugging Face file goes
 *   POST /api/library/imports/:id/draft-profile  {index?}: draft a checkpoint's profile and guide (again, after a failure)
 *   POST /api/library/lookup {url|query, type?, baseModel?}  a link's versions and files, or a Civitai search (type lora or checkpoint), without importing
 *   GET  /api/library/placement?key=          where model files live, and where one file sits
 *   PATCH /api/library/catalogue {key, patch} edit one catalogue entry; the reply has the previous values
 *   POST /api/library/catalogue/install {key} download an exact LoRA from its recorded provider
 *   POST /api/library/catalogue/undo {key}    undo its newest change (recorded as a change of its own)
 *   POST /api/library/catalogue/remove {key}  remove an unused catalogue entry or installed LoRA (undo restores the entry)
 *   POST /api/library/imports/image           {image: data URL, name}: a dropped PNG, WebP or JPEG
 *   GET  /api/library/imports/:id/picture     an image import's own picture
 *   POST /api/library/imports/:id/describe    describe an imported image with the vision model (a new record)
 *   POST /api/library/imports/:id/substitute  {index, accept}: keep a stand-in, or reject it for the exact file
 *   POST /api/library/imports/:id/offers      {index}: download one offered version or variant
 *   GET  /api/library/items                   installed and catalogued LoRAs and models, with provenance and updates
 *   GET  /api/library/updates                 update states; POST …/check checks now; POST …/apply {key, alternative?}
 *
 * MCP's admin tools (mcp/admin.ts) call these same routes; their imports and edits record chat as
 * the origin.
 */
import fs from "node:fs";
import path from "node:path";

import type { Express, Request } from "express";
import sharp from "sharp";

import { civitaiJson } from "../civitai/access.ts";
import { type CivitaiVersion, versionResource } from "../civitai/import.ts";
import type { registerPresetRoutes } from "../civitai/preset-routes.ts";
import { type RouteAccount, type RouteRun, directRoute } from "../domain/direct-route.ts";
import type { ModelImage } from "../domain/model-content.ts";
import { fileStem } from "../gallery/image-metadata.ts";
import { fromChat, localRefusal } from "../http/route-access.ts";
import type { LoraInfo } from "../lora/catalogue.ts";
import { forgetLora } from "../lora/stacks.ts";
import { withCatalogueSources } from "../model/catalogue-downloads.ts";
import { downloadState } from "../model/downloads.ts";
import { familyFromName } from "../model/family-catalogue.ts";
import { hfFetch, hfRevision } from "../model/hf-access.ts";
import {
  modelLibraryUrl,
  refreshWorkerModels,
  verifyWorkerFiles,
  workerInventory,
  workerModelFile,
} from "../model/worker-models.ts";
import { currentDataDir } from "../persistence/data-dir.ts";
import { writeBytesFileAsync } from "../persistence/json-store.ts";
import { logWarning } from "../runtime/crash-log.ts";
import {
  baseModelFolders,
  baseModelRoles,
  catalogueKinds,
  type createCatalogueStore,
  splitCatalogueKey,
} from "./catalogue.ts";
import {
  catalogueInstallSource,
  resolveCatalogueInstall,
  startLibraryDownload,
} from "./downloads.ts";
import { createImportEngine, importStore, publicImport, staleImport } from "./imports.ts";
import { libraryPlacement, lookupLibrary } from "./lookup.ts";
import { detectLink, resolveCivitaiModel, resolveHuggingFace } from "./sources.ts";
import { findSubstitute } from "./substitutes.ts";
import { createUpdateChecker, dailyMs } from "./updates.ts";

type ImportOptions = Parameters<typeof createImportEngine>[0];
type UpdateOptions = Parameters<typeof createUpdateChecker>[0];
type LookupOptions = Parameters<typeof lookupLibrary>[1];
type Want = Parameters<LookupOptions["inspect"]>[0];
type Entry = ReturnType<UpdateOptions["catalogue"]["entries"]>[string] & {
  folder: string;
  title?: string;
  version?: string;
  description?: string;
  bytes?: number;
  kind?: string;
  role?: string;
  type?: string;
  families?: string[];
  triggers?: string[];
  note?: string;
  hidden?: boolean;
  links?: { civitaiCom?: string; civitaiRed?: string; hf?: string };
};
type Entries = Record<string, Entry | undefined>;
type Catalogue = Pick<ReturnType<typeof createCatalogueStore>, "edit" | "undo"> & {
  entries(options?: { throttleMs?: number }): Record<string, Entry>;
  entry(key: string): Entry | null;
};
type InstalledFiles = Record<string, string[] | undefined>;
type Inventory = { files: InstalledFiles; current: boolean; inventoryError?: string };
type FileState = { status: string; unverified?: boolean };
type ProfileDefinition = { family: string; text: string };
type ModelProfile = {
  id: string;
  kind: string;
  label: string;
  family: string;
  familyName?: string;
  model: string;
  modelFiles?: string[];
};
type LibraryItem = Partial<Entry> & {
  key: string;
  file: string;
  folder: string;
  installed: boolean;
};
type ImageMatch = Awaited<ReturnType<NonNullable<ImportOptions["matchImage"]>>> & {
  matchedBy?: string;
};
type Description = Awaited<ReturnType<NonNullable<ImportOptions["describe"]>>>;
type PictureAssistant = {
  supportsVision(): Promise<boolean>;
  describe(input: {
    images: ModelImage[];
    profiles: Pick<ModelProfile, "id" | "label">[];
    loras: { name: string }[];
  }): Promise<Partial<Description> & { available: boolean; reason?: string }>;
};
type Download = NonNullable<ReturnType<NonNullable<UpdateOptions["downloads"]>>["active"]> & {
  file: string;
  folder: string;
};
type Downloads = {
  active: Download | null;
  recent?: Download[];
  queued?: Download[];
  paused?: Pick<Download, "file" | "folder" | "status" | "error">[];
};
type RouteOptions = Pick<ImportOptions, "store" | "draftProfile"> &
  Partial<Pick<ImportOptions, "startDownload">> &
  Pick<LookupOptions, "families" | "hfRequest"> &
  Pick<UpdateOptions, "repoint"> & {
    presets: Pick<ReturnType<typeof registerPresetRoutes>, "importImage" | "resolvePreset">;
    installed(): Promise<InstalledFiles>;
    latestInstalled?(): Promise<Inventory>;
    loraInfo(names: string[], options: { remote: boolean }): Promise<Record<string, LoraInfo>>;
    catalogue(): Catalogue;
    json?: typeof civitaiJson;
    inspect?(want: Want, options?: { verify?: boolean }): Promise<FileState>;
    downloads?(): Downloads;
    profiles?(): Promise<ModelProfile[]>;
    readyProfiles?: LookupOptions["profiles"];
    familiesOf?: UpdateOptions["familiesOf"];
    gguf?(): Promise<boolean>;
    assistant?(): PictureAssistant | null;
    profileDefinitions?(): Promise<ProfileDefinition[]>;
    references?(file: Want, options?: { includePresets?: boolean }): Promise<string[]>;
    removeFile?: typeof removeInstalled;
    forget?: typeof forgetLora;
    pictures?: ReturnType<typeof importPictures>;
    schedule?: boolean;
  };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const pictureEdge = 1280;
const maxImageBytes = 24 * 1024 * 1024;
const imageDataUrl = /^data:image\/(png|webp|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/;

/** A dropped image from its data URL, or an error saying why not. */
export function imageFromUpload(value: unknown) {
  const match = imageDataUrl.exec(String(value || ""));
  if (!match) throw new Error("Drop a PNG, WebP or JPEG image.");
  const data = Buffer.from(match[2], "base64");
  if (!data.length || data.length > maxImageBytes)
    throw new Error("That image is too large to import (24 MB at most).");
  return data;
}

/**
 * A dropped image's recorded file, found in this order: a catalogue entry with its checksum
 * (SHA-256 or its AutoV2 prefix), the exact file name installed, the exact Civitai version (by
 * version id or hash, which also gives its download), then the same name installed. Otherwise it
 * is unsourced: named, but with nothing to download it from.
 */
export async function matchImageResource(
  item: Parameters<NonNullable<ImportOptions["matchImage"]>>[0],
  {
    installed = {},
    entries = {},
    json = null,
  }: { installed?: InstalledFiles; entries?: Entries; json?: typeof civitaiJson | null } = {},
): Promise<ImageMatch> {
  const folders: readonly string[] = baseModelRoles.has(item.role)
    ? baseModelFolders
    : [item.folder];
  const label = item.name || item.file;
  const fromEntry = (key: string, matchedBy: string, extra: Pick<ImageMatch, "nameOnly"> = {}) => {
    const { folder, file } = splitCatalogueKey(key);
    const entry = entries[key];
    const url = entry?.links?.civitaiCom || entry?.links?.hf || "";
    return {
      name: entry?.title || label,
      version: entry?.version || "",
      baseModel: entry?.baseModel || "",
      want: {
        file,
        folder,
        sha256: entry?.sha256 || "",
        bytes: entry?.bytes || 0,
        source: { ...entry?.source, ...(url ? { url } : {}) },
      },
      matchedBy,
      note: "",
      ...extra,
    };
  };
  if (item.hash) {
    const key = Object.keys(entries).find(
      (candidate) =>
        folders.includes(splitCatalogueKey(candidate).folder) &&
        entries[candidate]?.sha256?.startsWith(item.hash),
    );
    if (key) return fromEntry(key, "hash");
  }
  for (const folder of folders) {
    if (item.file && (installed[folder] || []).includes(item.file)) {
      const entry = entries[`${folder}/${item.file}`];
      const differs = item.hash && entry?.sha256 && !entry.sha256.startsWith(item.hash);
      if (!differs)
        return fromEntry(`${folder}/${item.file}`, "name", entry?.sha256 ? {} : { nameOnly: true });
    }
  }
  if (json && (item.versionId || item.hash)) {
    try {
      const version = (await json(
        item.versionId ? `model-versions/${item.versionId}` : `model-versions/by-hash/${item.hash}`,
      )) as CivitaiVersion;
      const resource = versionResource(version, item.strength ?? 1);
      if (resource.folder && resource.file)
        return {
          name: resource.name,
          version: resource.version,
          baseModel: resource.baseModel,
          want: {
            file: resource.file,
            folder: resource.folder,
            sha256: resource.sha256,
            bytes: resource.bytes,
            source: {
              provider: "civitai",
              modelId: version.modelId,
              versionId: version.id,
              url: resource.sourceUrl,
            },
          },
          spec: resource.spec,
          supported: Boolean(resource.spec),
          note: resource.note,
          matchedBy: item.versionId ? "version" : "hash",
          ...(resource.unavailable ? { unavailable: resource.unavailable } : {}),
        };
    } catch {
      /* Not on Civitai, or offline: try the name. */
    }
  }
  const stem = fileStem(item.file || item.name);
  for (const folder of folders) {
    const found = stem && (installed[folder] || []).find((name) => fileStem(name) === stem);
    if (found)
      return fromEntry(
        `${folder}/${found}`,
        "name",
        entries[`${folder}/${found}`]?.sha256 ? {} : { nameOnly: true },
      );
  }
  return {
    name: label,
    want: { file: item.file || "", folder: folders[0], sha256: "" },
    unsourced: true,
    nameOnly: true,
    note: "No download source was recorded. Install it by name, or import its model link.",
  };
}

/**
 * Removes an installed model file, only when it is still the one recorded (by checksum when known);
 * `reachable` is false when the model library's worker didn't answer, so nothing was removed.
 */
async function removeInstalled(want: Want) {
  if (!want?.file || !Object.hasOwn(catalogueKinds, want.folder))
    throw new Error("That isn't a model file Studio manages.");
  if (!modelLibraryUrl()) return { removed: false, reachable: false };
  const names = subfolders[want.folder] || [want.folder];
  const reachable = await refreshWorkerModels({ force: true }).then(
    () => true,
    () => false,
  );
  if (!reachable) return { removed: false, reachable };
  const file = workerInventory().files.find((item) =>
    names.some((folder) => item.path === `${folder}/${want.file}`),
  );
  if (!file) return { removed: false };
  const spec = { folder: file.path.split("/")[0], file: want.file };
  // The worker removes only a file matching a checksum; an entry without one uses the copy's own.
  const sha256 = want.sha256 || (await workerModelFile(spec, "hash")).sha256;
  const { removed } = await workerModelFile({ ...spec, sha256 }, "remove");
  const latest = await refreshWorkerModels({ force: true });
  if (latest.files.some((item) => item.path === file.path))
    throw new Error("The file is still installed.");
  return { removed };
}

/** Each import's own picture (longest edge 1280 px, WebP); `recorded(id)`: its import is kept. */
function importPictures({
  dataDir = currentDataDir(),
  recorded,
}: {
  dataDir?: string;
  recorded(id: string): boolean;
}) {
  const dir = path.join(dataDir, "library", "import-pictures");
  const fileFor = (id: string) =>
    /^imp-[a-z0-9]{6,40}$/.test(String(id)) ? path.join(dir, `${id}.webp`) : "";
  return {
    file: fileFor,
    async save(id: string, buffer: Buffer) {
      const target = fileFor(id);
      if (!target) return false;
      const data = await sharp(buffer, { limitInputPixels: 80_000_000 })
        .rotate()
        .resize({
          width: pictureEdge,
          height: pictureEdge,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 82 })
        .toBuffer();
      await writeBytesFileAsync(target, data, { mode: 0o600 });
      // Pictures of pruned imports go too.
      const names = await fs.promises.readdir(dir).catch(() => []);
      if (names.length > 520)
        for (const name of names)
          if (name.endsWith(".webp") && !recorded(name.slice(0, -5)))
            await fs.promises.rm(path.join(dir, name), { force: true });
      return true;
    },
    async copy(from: string, to: string) {
      if (!fileFor(from) || !fileFor(to)) return false;
      await fs.promises.copyFile(fileFor(from), fileFor(to));
      return true;
    },
  };
}

const subfolders: Record<string, string[] | undefined> = {
  diffusion_models: ["diffusion_models", "unet"],
  text_encoders: ["text_encoders", "clip"],
};

/** Whether a wanted file is installed: by checksum when known (or `verify`), else by name and size. */
async function inspectInstalled(want: Want, { verify = false } = {}): Promise<FileState> {
  if (!want?.file || !Object.hasOwn(catalogueKinds, want.folder)) return { status: "missing" };
  const names = subfolders[want.folder] || [want.folder];
  const sized = (size: number) => !want.bytes || Math.abs(size - want.bytes) <= 2048;
  await refreshWorkerModels();
  const file = workerInventory().files.find((item) =>
    names.some((folder) => item.path === `${folder}/${want.file}`),
  );
  if (!file) return { status: "missing" };
  if (!want.sha256) return { status: "installed", unverified: true };
  if (verify) {
    const hash = (
      await workerModelFile({ folder: file.path.split("/")[0], file: want.file }, "hash")
    ).sha256;
    return hash === want.sha256 ? { status: "installed" } : { status: "conflict" };
  }
  return sized(file.size) ? { status: "installed", unverified: true } : { status: "conflict" };
}

/**
 * Whether a wanted file is among the last known installed files (`installed`: {folder: names}),
 * for when the model library's worker isn't answering: the import needs that folder and filename,
 * and the catalogue must not record a different checksum there.
 */
export function knownInstalled(
  want: Want,
  { installed = {}, entries = {} }: { installed?: InstalledFiles; entries?: Entries } = {},
): FileState {
  if (!want?.file || !installed[want.folder]?.includes(want.file)) return { status: "missing" };
  const key = `${want?.folder}/${want?.file}`;
  const recorded = entries[key]?.sha256;
  return want.sha256 && recorded && recorded !== want.sha256
    ? { status: "conflict" }
    : { status: "installed", unverified: true };
}

const itemFields = [
  "modelType",
  "kind",
  "title",
  "version",
  "baseModel",
  "families",
  "guidance",
  "hidden",
  "role",
  "type",
  "triggers",
  "strength",
  "tags",
  "note",
  "uncensored",
  "links",
  "source",
  "origin",
  "sha256",
  "bytes",
  "aiDrafted",
] as const;

// Model files whose name alone can say their family when no profile uses them.
const namedSources: Record<string, string | undefined> = {
  checkpoints: "checkpoint",
  diffusion_models: "unet",
};

/**
 * The families of an uncatalogued model file: those of the profiles whose definition names it
 * (`profiles`: [{family, text}]), else a family read from a checkpoint's or diffusion model's name.
 */
function modelFileFamilies(folder: string, file: string, profiles: ProfileDefinition[]) {
  const quoted = JSON.stringify(file);
  const used = profiles.filter((profile) => profile.family && profile.text.includes(quoted));
  if (used.length) return [...new Set(used.map((profile) => profile.family))].sort();
  if (!namedSources[folder]) return [];
  const named = familyFromName(file, namedSources[folder]);
  if (named === "sdxl_or_sd15") return [/1[._]?5|sd15|v1[-_]5/i.test(file) ? "sd15" : "sdxl"];
  return named ? [named] : [];
}

/**
 * Installed files (`installed`: {folder: names}) joined with the catalogue (`entries`), plus
 * catalogue entries that aren't installed. `loraInfo` fills a LoRA's role and base from its file;
 * `profiles` ([{family, text}], each saved profile's definition) the families of other model files.
 */
export function libraryItems({
  installed = {},
  entries = {},
  loraInfo = {},
  profiles = [],
}: {
  installed?: InstalledFiles;
  entries?: Entries;
  loraInfo?: Record<string, LoraInfo>;
  profiles?: ProfileDefinition[];
}) {
  const items = new Map<string, LibraryItem>();
  const add = (folder: string, file: string, isInstalled: boolean) => {
    const key = `${folder}/${file}`;
    const entry = entries[key];
    const info: LoraInfo = folder === "loras" ? loraInfo[file] || {} : {};
    const item: LibraryItem = items.get(key) || {
      key,
      folder,
      file,
      kind: catalogueKinds[folder as keyof typeof catalogueKinds],
      installed: false,
    };
    const fields: Record<string, unknown> = item;
    for (const field of itemFields) {
      const value = entry?.[field];
      if (value !== undefined && value !== "") fields[field] = value;
    }
    if (!item.title && info.title) item.title = info.title;
    if (item.hidden === undefined && info.hidden) item.hidden = true;
    if (!item.role && info.role) item.role = info.role;
    if (!item.type && info.type) item.type = info.type;
    if (!item.baseModel && info.base) item.baseModel = info.base;
    if ((!item.families || !item.families.length) && info.families?.length)
      item.families = info.families;
    if ((!item.triggers || !item.triggers.length) && info.triggers?.length)
      item.triggers = info.triggers;
    if (folder !== "loras" && !item.families?.length) {
      const found = modelFileFamilies(folder, file, profiles);
      if (found.length) item.families = found;
    }
    if (!item.note && info.note) item.note = info.note;
    if (entry?.description) item.description = String(entry.description).slice(0, 600);
    if (!item.links?.civitaiCom && !item.links?.hf && info.sourceUrl)
      item.links = { ...item.links, civitaiCom: info.sourceUrl };
    item.installed ||= isInstalled;
    items.set(key, item);
  };
  for (const [folder, names] of Object.entries(installed))
    for (const name of names || []) if (typeof name === "string" && name) add(folder, name, true);
  for (const key of Object.keys(entries)) {
    const [folder, ...rest] = key.split("/");
    if (!items.has(key)) add(folder, rest.join("/"), false);
  }
  return [...items.values()].sort((a, b) => (a.title || a.file).localeCompare(b.title || b.file));
}

/**
 * `presets` is what registerPresetRoutes returns (importImage, resolvePreset); `installed()` the
 * files ComfyUI lists per folder; `loraInfo(names)` the LoRA metadata (lora/info.ts);
 * `catalogue()` the catalogue store.
 */
export function registerLibraryRoutes(
  app: Express,
  {
    presets,
    installed,
    /** {files, current}: the files `installed` lists as last known, without waiting on the worker. */
    latestInstalled = async () => ({ files: await installed(), current: true }),
    loraInfo,
    catalogue,
    json = civitaiJson,
    hfRequest = hfFetch,
    inspect = inspectInstalled,
    downloads = downloadState,
    startDownload = startLibraryDownload,
    store = importStore(),
    /** [{id, label, kind, family, familyName, model}]: the image profiles and the base model each runs. */
    profiles = async () => [],
    /** Drafts a checkpoint import's profile and guide (profile/drafts.ts), or null. */
    draftProfile = null,
    /** Lookup: the family ids for a base model and the ready profiles it may fit. */
    families = () => [],
    readyProfiles = async () => [],
    /** Family ids for a base model name ("Flux.1 D", "sdxl"). */
    familiesOf = () => [],
    /** Whether the worker has the GGUF loader nodes. */
    gguf = async () => false,
    /** The prompt assistant engine (assistant.ts), or null while it is unset. */
    assistant = () => null,
    /** Each saved profile's family and definition text, [{family, text}]: which model files it names. */
    profileDefinitions = async () => [],
    /** Moves profiles from an updated file's old name to its new one: the names it moved. */
    repoint = async () => [],
    /** What still uses a model file: ['the Flux Dev profile', …] (update clean-up, Decision 4). */
    references = async () => [],
    removeFile = removeInstalled,
    /** Takes a removed LoRA out of every account's stacks, strengths, ratings, recents and presets (lora/stacks.ts). */
    forget = forgetLora,
    pictures = importPictures({ recorded: (id) => Boolean(store.get(id)) }),
    schedule = true,
  }: RouteOptions,
) {
  // One answer for a burst of reads (a list of imports asks for every file's stand-in).
  const recent = <Value>(load: () => Promise<Value>, ms = 5000) => {
    let at = 0;
    let value: Promise<Value> | null = null;
    return async () => {
      if (!value || Date.now() - at > ms) {
        value = load();
        at = Date.now();
        value.catch(() => {
          value = null;
        });
      }
      return value;
    };
  };
  const installedNow = recent(() => installed());
  const profilesNow = recent(() => profiles());
  const visionNow = async () => {
    const engine = assistant();
    if (!engine)
      return {
        available: false,
        reason: "The prompt assistant must be configured to describe images.",
      };
    try {
      return (await engine.supportsVision())
        ? { available: true, reason: "" }
        : {
            available: false,
            reason:
              "The running text model can't read images. Start one that does in Settings › Workers.",
          };
    } catch {
      return { available: false, reason: "The prompt assistant is unavailable." };
    }
  };
  const describePicture: NonNullable<ImportOptions["describe"]> = async ({ id }) => {
    const engine = assistant();
    if (!engine) throw new Error("The prompt assistant isn't set up.");
    const file = pictures.file(id);
    const data = (await fs.promises.readFile(file)).toString("base64");
    const offered = await profilesNow().catch(() => []);
    const files = await installedNow().catch((): InstalledFiles => ({}));
    const loras = (files.loras || []).map((name) => ({ name }));
    const result = await engine.describe({
      images: [{ mime: "image/webp", data }],
      profiles: offered.map(({ id: profileId, label }) => ({ id: profileId, label })),
      loras,
    });
    if (!result.available || result.prompt === undefined)
      throw new Error(result.reason || "The running text model can't read images.");
    return {
      ...result,
      prompt: result.prompt,
      profileLabel: offered.find((item) => item.id === result.profileId)?.label || "",
      loras: result.loras || [],
    };
  };
  const engine = createImportEngine({
    store,
    detect: detectLink,
    // ComfyUI's model library is parked while Radiance holds the GPUs: its last known files answer then.
    inspect: (want, options) =>
      inspect(want, options).catch(async () => {
        const { files } = await latestInstalled().catch(() => ({ files: {} }));
        return knownInstalled(want, {
          installed: files,
          entries: catalogue().entries({ throttleMs: 5000 }),
        });
      }),
    downloads,
    startDownload,
    catalogue: { edit: (...args) => catalogue().edit(...args) },
    draftProfile,
    resolveCivitai: async (url) =>
      resolveCivitaiModel(url, { json, familiesOf, gguf: await gguf().catch(() => false) }),
    resolveHf: async (url) =>
      resolveHuggingFace(url, { request: hfRequest, gguf: await gguf().catch(() => false) }),
    importImage: (url) => presets.importImage(url),
    resolvePreset: (id, options) => presets.resolvePreset(id, options),
    matchImage: async (item) =>
      matchImageResource(item, {
        installed: await installedNow().catch(() => ({})),
        entries: catalogue().entries({ throttleMs: 5000 }),
        json,
      }),
    substituteFor: async (resource, record) => {
      const files = Object.entries(await installedNow().catch(() => ({}))).flatMap(
        ([folder, names]) => (names || []).map((file) => ({ folder, file })),
      );
      const list = (await profilesNow().catch(() => [])).filter((item) => item.kind !== "video");
      const [family] = familiesOf(
        resource.baseModel || record?.baseModel || resource.want.file || resource.name || "",
      );
      return findSubstitute(
        {
          file: resource.want.file,
          name: resource.want.file ? "" : resource.name,
          folder: resource.want.folder,
        },
        files,
        {
          role: resource.role,
          family,
          familyName: list.find((item) => item.family === family)?.familyName || "",
          profiles: list,
        },
      );
    },
    profileFor: async (file) =>
      (await profilesNow().catch(() => [])).find(
        (item) => item.kind !== "video" && (item.modelFiles ?? [item.model]).includes(file),
      )?.id || "",
    pictures,
    describe: describePicture,
    vision: visionNow,
    versionSpec: async (versionId) => {
      const { spec, note } = versionResource(
        (await json(`model-versions/${versionId}`)) as CivitaiVersion,
      );
      if (!spec) throw new Error(note);
      return spec;
    },
  });
  const installedKeys = (files: InstalledFiles) =>
    new Set(
      Object.entries(files).flatMap(([folder, names]) =>
        (names || []).map((file) => `${folder}/${file}`),
      ),
    );
  const updates = createUpdateChecker({
    catalogue: {
      entries: () => withCatalogueSources(catalogue().entries({ throttleMs: 5000 })),
      edit: (...args) => catalogue().edit(...args),
    },
    installed: async () => installedKeys((await latestInstalled()).files),
    verifyCopies: verifyWorkerFiles,
    json: async (path) => (await json(path)) as Awaited<ReturnType<UpdateOptions["json"]>>,
    hfMetadata: (repo) => hfRevision(repo, "main", { request: hfRequest }),
    familiesOf,
    startDownload,
    downloads,
    inspect,
    repoint,
    references,
    removeFile,
  });
  if (schedule) {
    const check = () =>
      updates.check().catch((error) => logWarning(`The update check failed: ${error.message}`));
    setTimeout(check, 10 * 60 * 1000).unref?.();
    setInterval(check, dailyMs).unref?.();
    setInterval(() => {
      updates.settle().catch(() => undefined);
    }, 30 * 1000).unref?.();
  }
  const by = (account: RouteAccount) =>
    String(account?.userId || account?.id || account?.username || "");
  const origin = <Origin extends string>(account: RouteAccount, other: Origin) =>
    fromChat(account) ? "chat" : other;
  const ok = (payload: object) => ({ status: 200, payload: { ok: true, ...payload } });
  /** A Library route: administrators only; a failure answers 400. */
  const route = (method: "GET" | "POST" | "DELETE" | "PATCH", path: string, run: RouteRun) =>
    directRoute(app, method, path, async (account, input) => {
      const refused = localRefusal(account);
      if (refused) return refused;
      try {
        return await run(account, input);
      } catch (error) {
        return { status: 400, payload: { error: messageOf(error) } };
      }
    });
  app.use(
    [
      "/api/library/imports",
      "/api/library/items",
      "/api/library/lookup",
      "/api/library/placement",
      "/api/library/catalogue",
      "/api/library/updates",
    ],
    (_req, res, next) => {
      res.setHeader("Cache-Control", "no-store");
      next();
    },
  );

  route("GET", "/api/library/imports", async () =>
    ok({ imports: (await engine.list()).map(publicImport), vision: await visionNow() }),
  );
  route("POST", "/api/library/imports/image", async (account, { body }) => {
    const record = await engine.createFromImage({
      data: imageFromUpload(body?.image),
      name: String(body?.name || ""),
      by: by(account),
      origin: origin(account, "ui"),
    });
    return ok({ import: publicImport(record) });
  });
  app.get(
    "/api/library/imports/:id/picture",
    (req: Request<{ id: string }> & { studioAccount?: RouteAccount }, res) => {
      const refused = localRefusal(req.studioAccount);
      if (refused) return res.status(refused.status).json(refused.payload);
      const file = store.get(req.params.id)?.picture ? pictures.file(req.params.id) : "";
      if (!file || !fs.existsSync(file)) return res.sendStatus(404);
      res.setHeader("Cache-Control", "private, max-age=86400");
      res.type("webp").sendFile(file, { dotfiles: "allow" });
    },
  );
  route("POST", "/api/library/imports/:id/describe", async (account, { params }) =>
    ok({
      import: publicImport(
        await engine.describeImport(params.id, { by: by(account), origin: origin(account, "ui") }),
      ),
    }),
  );
  route("POST", "/api/library/imports/:id/substitute", async (_account, { params, body }) =>
    ok({
      import: publicImport(
        await engine.chooseSubstitute(
          params.id,
          Number(body?.index),
          body?.accept === true,
          body?.expected,
        ),
      ),
    }),
  );
  route("POST", "/api/library/imports/:id/offers", async (account, { params, body }) => {
    const result = await engine.acceptOffer(params.id, Number(body?.index), { by: by(account) });
    return ok({
      import: publicImport(result.record),
      queued: result.queued,
      failures: result.failures,
    });
  });
  /** A new import of a Civitai or Hugging Face link, as the browser and MCP see it. */
  const importLink = async (account: RouteAccount, url: unknown) =>
    publicImport(
      await engine.create(String(url || ""), { by: by(account), origin: origin(account, "ui") }),
    );
  // A failed resolve is still a record (with its reason), so it answers like any other.
  route("POST", "/api/library/imports", async (account, { body }) =>
    ok({ import: await importLink(account, body?.url) }),
  );
  /** Forgets a record and its picture; downloaded model files stay. */
  const forgetImport = (id: string) => {
    if (!store.remove(id)) return false;
    const picture = pictures.file(id);
    if (picture) fs.rmSync(picture, { force: true });
    return true;
  };
  route("POST", "/api/library/imports/clear-stale", async () => {
    const stale = (await engine.list()).filter(staleImport);
    return ok({ cleared: stale.filter((record) => forgetImport(record.id)).length });
  });
  route("POST", "/api/library/imports/download-missing", async (account) =>
    ok(await engine.downloadAllMissing({ by: by(account) })),
  );
  route("DELETE", "/api/library/imports/:id", async (_account, { params }) =>
    forgetImport(params.id) ? ok({}) : { status: 404, payload: { error: "That import is gone." } },
  );
  route("GET", "/api/library/imports/:id", async (_account, { params }) => {
    const record = await engine.open(params.id);
    if (!record) return { status: 404, payload: { error: "That import is gone." } };
    return ok({ import: publicImport(record) });
  });
  route("POST", "/api/library/imports/:id/download", async (account, { params, body }) => {
    const indices = Array.isArray(body?.indices)
      ? body.indices.filter(
          (value: unknown): value is number =>
            typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
        )
      : null;
    const result = await engine.downloadMissing(params.id, { indices, by: by(account) });
    return ok({
      import: publicImport(result.record),
      queued: result.queued,
      failures: result.failures,
    });
  });
  route("POST", "/api/library/imports/:id/folder", async (_account, { params, body }) =>
    ok({
      import: publicImport(
        await engine.setFolder(params.id, Number(body?.index), String(body?.folder || "")),
      ),
    }),
  );
  route("POST", "/api/library/imports/:id/draft-profile", async (account, { params, body }) => {
    const index = Number.isSafeInteger(body?.index) && body.index >= 0 ? body.index : null;
    return ok({ import: publicImport(await engine.draft(params.id, { by: by(account), index })) });
  });
  route("GET", "/api/library/items", async () => {
    // Unknown installed files are reported as such, not shown as none installed.
    const { files, current, inventoryError } = await latestInstalled().catch(
      (error: unknown): Inventory => ({
        files: {},
        current: false,
        inventoryError: messageOf(error),
      }),
    );
    const [info, definitions] = await Promise.all([
      // A worker that isn't answering is not asked for each LoRA's metadata.
      loraInfo(files.loras || [], { remote: current }).catch(() => ({})),
      profileDefinitions().catch(() => []),
    ]);
    const have = inventoryError ? null : installedKeys(files);
    const state = await updates.settle(have, { waitForDownloads: false });
    const transfers = downloads();
    const byFile = new Map(
      [
        [...(transfers.recent || [])].reverse(),
        transfers.paused || [],
        transfers.queued || [],
        [transfers.active],
      ]
        .flat()
        .filter((download) => download != null)
        .map((download) => [`${download.folder}/${download.file}`, download]),
    );
    const entries = catalogue().entries({ throttleMs: 5000 });
    const inventory = new Map(workerInventory().files.map((file) => [file.path, file]));
    const storedFile = ({ folder, file }: Pick<LibraryItem, "folder" | "file">) =>
      (subfolders[folder] || [folder])
        .map((name) => inventory.get(`${name}/${file}`))
        .find((entry) => entry?.size);
    const items = libraryItems({
      installed: files,
      entries,
      loraInfo: info,
      profiles: definitions,
    }).map((item) => {
      const update = item.installed ? state.byEntry[item.key] : null;
      const applied = state.applied[item.key];
      const installable = !item.installed && Boolean(catalogueInstallSource(entries[item.key]));
      const download = installable && byFile.get(item.key);
      const stored = item.installed ? storedFile(item) : undefined;
      const bytes = item.bytes || stored?.size;
      return {
        ...item,
        ...(bytes ? { bytes } : {}),
        ...(stored?.mtimeMs == null ? {} : { updatedAt: stored.mtimeMs }),
        ...(update ? { update } : {}),
        ...(applied ? { applied } : {}),
        ...(installable ? { installable } : {}),
        ...(download ? { install: { state: download.status, note: download.error || "" } } : {}),
      };
    });
    return ok({
      items,
      updates: { checkedAt: state.checkedAt, available: state.available },
      ...(inventoryError ? { inventoryError } : {}),
    });
  });
  route("POST", "/api/library/lookup", async (_account, { body }) => {
    const entries = catalogue().entries({ throttleMs: 5000 });
    const found = await lookupLibrary(
      {
        url: String(body?.url || "").trim(),
        query: String(body?.query || ""),
        type: ["lora", "checkpoint"].includes(body?.type) ? body.type : "",
        baseModel: String(body?.baseModel || ""),
      },
      {
        json,
        hfRequest,
        inspect,
        families,
        profiles: readyProfiles,
        adapter: ({ file, sha256 }) => {
          const entry = entries[`loras/${file}`];
          return sha256 && entry?.sha256 === sha256 ? entry : null;
        },
      },
    );
    return ok({ lookup: found });
  });
  route("GET", "/api/library/placement", async (_account, { query }) => {
    await refreshWorkerModels().catch(() => null);
    return ok({
      placement: libraryPlacement({ key: String(query.key || "") }, { inventory: workerInventory }),
    });
  });
  route("POST", "/api/library/catalogue/install", async (_account, { body }) => {
    const entry = catalogue().entry(String(body?.key || ""));
    if (!entry) return { status: 404, payload: { error: "That entry isn't in the catalogue." } };
    const spec = await resolveCatalogueInstall(entry, { json, request: hfRequest });
    const { status, id } = await startDownload(spec);
    return ok({ id, status });
  });

  // One entry's edit, as Studio's catalogue keeps it: the previous values come back, so it can be undone.
  route("PATCH", "/api/library/catalogue", async (account, { body }) => {
    const key = String(body?.key || "");
    const { entry, previous } = catalogue().edit(key, body?.patch, {
      by: by(account),
      origin: origin(account, "admin"),
    });
    return ok({ key, entry, previous });
  });
  route("POST", "/api/library/catalogue/undo", async (account, { body }) => {
    const key = String(body?.key || "");
    return ok({ key, entry: catalogue().undo(key, { by: by(account) }) });
  });
  // Removes an entry and its installed file, unless a profile still uses it; a LoRA leaves every
  // account's stacks, strengths, ratings, recents and presets once its file is gone.
  route("POST", "/api/library/catalogue/remove", async (account, { body }) => {
    const key = String(body?.key || "");
    const entry = catalogue().entry(key);
    const { folder, file } = splitCatalogueKey(key);
    if (!entry && (folder !== "loras" || !(await latestInstalled()).files.loras?.includes(file)))
      return {
        status: 404,
        payload: { error: "That entry is no longer in the library." },
      };
    const users = await references({ folder, file }, { includePresets: folder !== "loras" });
    if (users.length)
      return {
        status: 409,
        payload: { error: `Still used by ${users.join(", ")}.`, users },
      };
    const { removed, reachable = true } = await removeFile({
      folder,
      file,
      sha256: entry?.sha256 || "",
    });
    if (!entry && !reachable)
      return {
        status: 503,
        payload: {
          error: "The model library is unavailable. Try again when it is running.",
        },
      };
    const inventory = reachable ? null : await latestInstalled().catch(() => null);
    const kept = inventory?.files[folder]?.includes(file);
    if (folder === "loras" && reachable) forget(file);
    if (entry)
      catalogue().edit(
        key,
        { removed: true },
        { by: by(account), origin: origin(account, "admin") },
      );
    return ok({
      key,
      fileRemoved: removed,
      ...(kept
        ? {
            note: "ComfyUI isn't running, so the file can't be deleted; the entry is removed and the file stays. Start it in Settings › Workers, undo and remove again to delete the file.",
          }
        : !reachable
          ? {
              note: "The file could not be checked. The entry is removed. Start ComfyUI in Settings › Workers, undo and remove again to check the file.",
            }
          : {}),
    });
  });
  route("GET", "/api/library/updates", async () =>
    ok(await updates.settle().catch(() => updates.summary())),
  );
  route("POST", "/api/library/updates/check", async (_account, { body }) => {
    const keys = Array.isArray(body?.keys) ? body.keys.map(String).slice(0, 300) : null;
    return ok(await updates.check({ keys }));
  });
  route("POST", "/api/library/updates/apply", async (account, { body }) => {
    // Update All: `{ all: true }` applies every free update at once.
    if (body?.all === true) {
      const applied = await updates.applyAll({ by: by(account) });
      return ok({ ...(await updates.summary()), ...applied });
    }
    const applied = await updates.apply(String(body?.key || ""), {
      alternative: body?.alternative === true,
      by: by(account),
    });
    // `applied` is this key's record; the summary's map of every applied update would hide it.
    return ok({ ...(await updates.summary()), applied });
  });
  return { engine, updates, importLink };
}
