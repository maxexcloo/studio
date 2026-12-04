/**
 * One catalogue for every model file Studio knows about (LoRAs, checkpoints, diffusion models,
 * text encoders, VAEs and CLIP vision), keyed by `folder/file`, with provenance and a hash index:
 * `<data>/library/catalogue.json`.
 *
 * The `manifest` layer copies the pinned model manifest, `<data>/config/models.json`, which stays
 * where it is and is never written here: the layer is refreshed when the file changes and kept
 * when it goes, so the sync is idempotent. The other layers have no source file. `provider` holds
 * the Civitai and Hugging Face download specs, keyed by download id, which library/downloads.ts
 * records here. `definitions` holds the model metadata migrate-runtime folded in from the retired
 * lora-catalogue.json `seed` and `admin` layers. Studio's own edits are a layer above all of them.
 * On a conflict the more specific source wins: edits over definitions over provider details over
 * the manifest, except that provider metadata wins for links and hashes.
 *
 * This module is the catalogue's only writer; writes are atomic (json-store.ts).
 */
import fs from "node:fs";
import path from "node:path";

import { type LoraConstraints, loraRoles, loraTypes } from "../../shared/profiles.ts";
import { isObject } from "../domain/values.ts";
import { currentDataDir } from "../persistence/data-dir.ts";
import { readJsonFile, writeJsonFile } from "../persistence/json-store.ts";
import { logger } from "../runtime/crash-log.ts";

export const catalogueKinds = Object.freeze({
  loras: "lora",
  checkpoints: "checkpoint",
  diffusion_models: "diffusion_model",
  text_encoders: "text_encoder",
  vae: "vae",
  clip_vision: "clip_vision",
  SEEDVR2: "upscaler",
  ultralytics_bbox: "detector",
});
export const baseModelFolders = ["checkpoints", "diffusion_models"] as const;
export const baseModelRoles: ReadonlySet<string> = new Set(
  baseModelFolders.map((folder) => catalogueKinds[folder]),
);

export function isBaseModelFolder(folder: string | undefined) {
  return baseModelFolders.some((candidate) => candidate === folder);
}

const editOrigins = new Set(["admin", "import", "ai", "chat"]);
const historyLimit = 20;
type Links = { civitaiCom?: string; civitaiRed?: string; hf?: string };
type Strength = Partial<Record<"default" | "min" | "max" | "step", number>>;
type Source = {
  fileId?: number;
  modelId?: number;
  path?: string;
  provider: string;
  repo?: string;
  revision?: string;
  versionId?: number;
};
type Licence = { name: string; commercial: boolean | null; restrictions: string[] };
type Fields = {
  baseModel?: string;
  bytes?: number;
  compatibility?: LoraConstraints;
  description?: string;
  families?: string[];
  guidance?: string;
  hidden?: boolean;
  licence?: Licence;
  links?: Links;
  modelType?: string;
  negative?: string;
  note?: string;
  removed?: boolean;
  role?: (typeof loraRoles)[number];
  sha256?: string;
  source?: Source;
  strength?: Strength;
  tags?: string[];
  title?: string;
  triggers?: string[];
  type?: (typeof loraTypes)[number];
  unavailableReason?: string;
  uncensored?: boolean | null;
  version?: string;
};
type ProviderDownload = Pick<
  Fields,
  | "baseModel"
  | "bytes"
  | "compatibility"
  | "description"
  | "modelType"
  | "note"
  | "role"
  | "uncensored"
  | "version"
  | "sha256"
> & {
  file?: string;
  folder: string;
  id: string;
  label?: string;
  sourceUrl?: string;
  strengthRange?: Strength;
  trainedWords?: string[];
  url?: string;
};
type ManifestEntry = { path: string; sha256: string; size: number; source?: string; url?: string };
type EditHistory = { at: string; by: string; patch: Record<string, unknown> };
type Edit = {
  aiDrafted?: boolean;
  by: string;
  editedAt: string;
  fields: Fields & Record<string, unknown>;
  history: EditHistory[];
  origin: string;
};
type CatalogueEntry = Omit<Fields, "source"> & {
  by: string;
  editedAt: string;
  file: string;
  folder: string;
  history: EditHistory[];
  kind: (typeof catalogueKinds)[keyof typeof catalogueKinds];
  origin: string;
  source: Source | null;
};
type CatalogueState = {
  version: 1;
  entries: Record<string, CatalogueEntry>;
  edits: Record<string, Edit>;
  layers: {
    definitions: Record<string, Fields>;
    manifest: Record<string, ManifestEntry>;
    provider: Record<string, ProviderDownload>;
  };
  migratedAt?: string;
  signatures: { manifest?: string };
  syncedAt?: string;
};
type StoreOptions = {
  dataDir?: string;
  environment?: NodeJS.ProcessEnv;
  familiesFromMetadata?: (metadata: Record<string, unknown>) => string[];
  log?: Pick<typeof logger, "info">;
};
type SyncPlan = { changed: string[]; counts: Record<string, number> };
const sha = (value: unknown) =>
  /^[a-f0-9]{64}$/i.test(String(value || "")) ? String(value).toLowerCase() : "";
const text = (value: unknown, limit = 300) =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";
const list = (value: unknown, limit = 30, size = 120): string[] =>
  (Array.isArray(value) ? value : [])
    .filter((item) => typeof item === "string" && item.trim() && item.trim() !== "[]")
    .map((item) => item.trim().slice(0, size))
    .slice(0, limit);
const safeKey = (folder: string, file?: string) => {
  const parts = String(file || "").split("/");
  if (
    !Object.hasOwn(catalogueKinds, folder) ||
    !file ||
    parts.some((part) => !part || part === "." || part === ".." || /[\\\x00-\x1f]/.test(part))
  )
    return "";
  return `${folder}/${file}`;
};

/** `folder/file` split back into its parts. */
export function splitCatalogueKey(key: unknown) {
  const [folder, ...rest] = String(key || "").split("/");
  return { folder, file: rest.join("/") };
}

/** Links from any URL a source gives: civitai.com, civitai.red or Hugging Face. */
function linksFrom(url: unknown): Links {
  if (typeof url !== "string" || !/^https:\/\//i.test(url)) return {};
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return {};
  }
  if (host === "civitai.com" || host.endsWith(".civitai.com")) return { civitaiCom: url };
  if (host === "civitai.red" || host.endsWith(".civitai.red")) return { civitaiRed: url };
  if (host === "huggingface.co") return { hf: url };
  return {};
}

/** Provider source fields from a download spec's id: civitai:<version>:<file> or hf:<repo>:<revision>:<path>. */
function providerSource(spec: ProviderDownload): Source | null {
  const civitai = /^civitai:(\d+):(\d+)$/.exec(spec?.id || "");
  if (civitai) {
    const modelId = /\/models\/(\d+)/.exec(spec.sourceUrl || "")?.[1];
    return {
      provider: "civitai",
      ...(modelId ? { modelId: Number(modelId) } : {}),
      versionId: Number(civitai[1]),
      fileId: Number(civitai[2]),
    };
  }
  const hf = /^hf:([^:/\s]+\/[^:/\s]+):([a-f0-9]{40}):(.+)$/i.exec(spec?.id || "");
  if (hf) return { provider: "hf", repo: hf[1], revision: hf[2], path: hf[3] };
  return null;
}

/** The retired lora-catalogue.json entry shape (lora/info.ts reads it) from Entry-shaped fields. */
function rawFromEdit(edit: Fields = {}) {
  const raw: Record<string, unknown> = {};
  for (const key of [
    "title",
    "baseModel",
    "description",
    "note",
    "guidance",
    "role",
    "negative",
    "uncensored",
    "type",
    "hidden",
    "unavailableReason",
  ] as const)
    if (edit[key] !== undefined) raw[key] = edit[key];
  if (edit.triggers !== undefined) raw.triggers = edit.triggers;
  if (edit.families !== undefined) raw.families = edit.families;
  if (edit.tags !== undefined) raw.tags = edit.tags;
  if (edit.compatibility !== undefined) raw.compatibility = edit.compatibility;
  const recommended = edit.strength?.default;
  if (Number.isFinite(recommended)) raw.recommendedStrength = recommended;
  if (
    isObject(edit.strength) &&
    Number.isFinite(edit.strength.min) &&
    Number.isFinite(edit.strength.max)
  )
    raw.strengthRange = {
      min: edit.strength.min,
      max: edit.strength.max,
      ...(edit.strength.step !== undefined ? { step: edit.strength.step } : {}),
      ...(Number.isFinite(edit.strength.default) ? { default: edit.strength.default } : {}),
    };
  const link = edit.links?.civitaiCom || edit.links?.civitaiRed || edit.links?.hf;
  if (link) raw.sourceUrl = link;
  return raw;
}

const editableFields = new Set([
  "title",
  "version",
  "baseModel",
  "modelType",
  "type",
  "families",
  "role",
  "triggers",
  "strength",
  "tags",
  "negative",
  "description",
  "note",
  "guidance",
  "uncensored",
  "licence",
  "links",
  "compatibility",
  "unavailableReason",
  // An administrator hid a LoRA from pickers and defaults; existing stacks still run it.
  "hidden",
  // An administrator removed the entry (library/routes.ts): it stays out of the catalogue until undone.
  "removed",
]);

/** What an import knows for certain about a file; never changed by hand. */
const provenanceFields = new Set(["sha256", "bytes", "source"]);

/**
 * An edit patch reduced to the fields Studio may change, each in its stored form. Throws on
 * anything else. `provenance` (imports only) also accepts the file's hash, size and source.
 */
function cleanCataloguePatch(patch: unknown, { provenance = false } = {}) {
  if (!isObject(patch)) throw new Error("A catalogue change is an object of fields.");
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === "notes") {
      clean.note = text(value, 500);
      continue;
    }
    if (!editableFields.has(key) && !(provenance && provenanceFields.has(key)))
      throw new Error(`${key} can't be changed in the catalogue.`);
    if (value === null) {
      clean[key] = null;
      continue;
    }
    switch (key) {
      case "type":
        if (!loraTypes.some((type) => type === value))
          throw new Error("type must be slider, style, character or concept.");
        clean.type = value;
        break;
      case "modelType":
        if (value !== "original" && value !== "finetune")
          throw new Error("modelType must be original or finetune.");
        clean.modelType = value;
        break;
      case "triggers":
      case "tags":
      case "families":
        clean[key] = list(value, key === "tags" ? 10 : 30, 80);
        break;
      case "uncensored":
        if (typeof value !== "boolean") throw new Error("uncensored must be true or false.");
        clean.uncensored = value;
        break;
      case "hidden":
        if (value !== true) throw new Error("hidden is true, or null to offer it again.");
        clean.hidden = true;
        break;
      case "removed":
        if (value !== true) throw new Error("removed is true, or null to restore the entry.");
        clean.removed = true;
        break;
      case "role":
        if (!loraRoles.some((role) => role === value))
          throw new Error("role must be effect, acceleration or supporting.");
        clean.role = value;
        break;
      case "strength": {
        if (!isObject(value)) throw new Error("strength is {default, min, max}.");
        const strength: Strength = {};
        for (const part of ["default", "min", "max", "step"] as const) {
          const number = value[part];
          if (typeof number === "number" && Number.isFinite(number)) strength[part] = number;
        }
        if (
          strength.min !== undefined &&
          strength.max !== undefined &&
          strength.min >= strength.max
        )
          throw new Error("strength.min must be below strength.max.");
        if (
          strength.default !== undefined &&
          (strength.default < (strength.min ?? -Infinity) ||
            strength.default > (strength.max ?? Infinity))
        )
          throw new Error("strength.default must lie between strength.min and strength.max.");
        if (
          strength.step !== undefined &&
          (strength.step <= 0 ||
            strength.step > (strength.max ?? Infinity) - (strength.min ?? -Infinity))
        )
          throw new Error(
            "strength.step must be above 0 and fit between strength.min and strength.max.",
          );
        clean.strength = strength;
        break;
      }
      case "links": {
        if (!isObject(value)) throw new Error("links is {civitaiCom, civitaiRed, hf}.");
        clean.links = Object.fromEntries(
          ["civitaiCom", "civitaiRed", "hf"].flatMap((part) => {
            const url = value[part];
            return typeof url === "string" && /^https:\/\//i.test(url) ? [[part, url]] : [];
          }),
        );
        break;
      }
      case "licence": {
        if (!isObject(value)) throw new Error("licence is {name, commercial, restrictions}.");
        clean.licence = {
          name: text(value.name, 120),
          commercial: typeof value.commercial === "boolean" ? value.commercial : null,
          restrictions: list(value.restrictions, 20, 120),
        };
        break;
      }
      case "compatibility":
        if (!isObject(value)) throw new Error("compatibility is an object.");
        clean.compatibility = structuredClone(value);
        break;
      case "sha256":
        if (!sha(value)) throw new Error("sha256 is 64 hex characters.");
        clean.sha256 = sha(value);
        break;
      case "bytes":
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
          throw new Error("bytes is a whole number.");
        clean.bytes = value;
        break;
      case "source": {
        if (
          !isObject(value) ||
          !["civitai", "hf", "manifest", "manual"].some((provider) => provider === value.provider)
        )
          throw new Error("source is {provider: civitai|hf|manifest|manual, …}.");
        const source: Source = { provider: value.provider as string };
        for (const part of ["modelId", "versionId", "fileId"] as const) {
          const number = value[part];
          if (typeof number === "number" && Number.isSafeInteger(number) && number > 0)
            source[part] = number;
        }
        for (const part of ["repo", "revision", "path"] as const) {
          const name = value[part];
          if (typeof name === "string" && name.trim()) source[part] = name.trim().slice(0, 300);
        }
        clean.source = source;
        break;
      }
      default:
        clean[key] = text(value, key === "description" ? 10000 : key === "guidance" ? 1000 : 500);
    }
  }
  return clean;
}

function readSource(file: string): { signature: string; value: unknown } {
  try {
    const stat = fs.statSync(file);
    return {
      signature: `${stat.size}:${stat.mtimeMs}`,
      value: JSON.parse(fs.readFileSync(file, "utf8")),
    };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { signature: "", value: undefined }
      : { signature: "unreadable", value: undefined };
  }
}

/** A catalogue store over one data folder. `familiesFromMetadata` (lora/info.ts) fills each entry's families. */
export function createCatalogueStore({
  dataDir = currentDataDir(),
  environment = process.env,
  familiesFromMetadata = () => [],
  log = logger,
}: StoreOptions = {}) {
  const file = path.join(dataDir, "library", "catalogue.json");
  const manifestPrefix = () =>
    String(environment.STUDIO_MODEL_MANIFEST_PREFIX || "").replace(/^\/+/, "");
  const manifestFile = path.join(dataDir, "config", "models.json");
  let state: CatalogueState | null = null;
  let hashIndex: Map<string, string[]> | null = null;
  let checkedAt = 0;

  const empty = (): CatalogueState => ({
    version: 1,
    entries: {},
    layers: { definitions: {}, manifest: {}, provider: {} },
    signatures: {},
    edits: {},
  });
  function load() {
    if (state) return state;
    try {
      const saved = readJsonFile(file) as CatalogueState | undefined;
      state =
        isObject(saved) && saved.version === 1
          ? { ...empty(), ...saved, layers: { ...empty().layers, ...saved.layers } }
          : empty();
    } catch {
      state = empty();
    }
    // Entries derive from the layers and edits, so a saved field Studio no longer keeps drops out.
    rebuild(state);
    return state;
  }

  /** The manifest's content as its layer stores it, keyed by catalogue key. */
  function layerFrom(value: unknown) {
    if (!Array.isArray(value)) return null;
    const layer: Record<string, ManifestEntry> = {};
    const prefix = manifestPrefix();
    for (const entry of value) {
      if (
        !isObject(entry) ||
        typeof entry.path !== "string" ||
        !sha(entry.sha256) ||
        !entry.path.startsWith(prefix)
      )
        continue;
      const { folder, file: name } = splitCatalogueKey(entry.path.slice(prefix.length));
      // ComfyUI reads unet/ as diffusion_models/.
      const key = safeKey(folder === "unet" ? "diffusion_models" : folder, name);
      if (key)
        layer[key] = {
          path: entry.path,
          sha256: sha(entry.sha256),
          size: Number(entry.size) || 0,
          ...(typeof entry.url === "string" && entry.url.startsWith("https://")
            ? { url: entry.url }
            : {}),
          ...(typeof entry.source === "string" ? { source: entry.source } : {}),
        };
    }
    return layer;
  }

  /** Rebuilds one key's entry after an edit, leaving it out while it is removed. */
  function place(current: CatalogueState, key: string) {
    if (current.edits[key]?.fields?.removed) delete current.entries[key];
    else current.entries[key] = build(key, current);
  }

  /** The merged entry for one key, from every layer and Studio's edits. */
  function build(key: string, current: CatalogueState): CatalogueEntry {
    const { folder, file: name } = splitCatalogueKey(key);
    const { layers, edits } = current;
    const definition = layers.definitions[key] || null;
    const providers = Object.values(layers.provider).filter(
      (spec) => safeKey(spec.folder, spec.file) === key,
    );
    const provider = providers.at(-1) || null;
    const manifest = layers.manifest[key] || null;
    const edit = edits[key] || null;
    const fields = { ...definition, ...edit?.fields };
    const pick = <K extends keyof Fields>(field: K, ...values: Fields[K][]) =>
      fields[field] !== undefined && fields[field] !== null
        ? fields[field]
        : values.find((value) => value !== undefined && value !== "" && value !== null);
    const providerTitle = provider
      ? [provider.label, provider.version]
          .filter((value) => typeof value === "string" && value.trim())
          .join(" · ")
      : "";
    const baseModel = pick("baseModel", text(provider?.baseModel, 100)) || "";
    const range = isObject(provider?.strengthRange) ? provider.strengthRange : null;
    const providerLinks = provider ? linksFrom(provider.sourceUrl) : {};
    const source = provider
      ? providerSource(provider)
      : manifest
        ? { provider: "manifest", path: manifest.path }
        : { provider: "manual" };
    const origin = edit?.origin || (definition ? "seed" : provider ? "import" : "manifest");
    const entry = {
      kind: catalogueKinds[folder as keyof typeof catalogueKinds],
      folder,
      file: name,
      sha256: pick("sha256", sha(provider?.sha256), manifest?.sha256) || "",
      bytes: Number(fields.bytes) || Number(provider?.bytes) || manifest?.size || 0,
      title: pick("title", providerTitle) || "",
      version: pick("version", text(provider?.version, 200)) || "",
      baseModel,
      ...(pick("type") ? { type: pick("type") } : {}),
      ...(["original", "finetune"].includes(pick("modelType", provider?.modelType) ?? "")
        ? { modelType: pick("modelType", provider?.modelType) }
        : {}),
      families:
        fields.families ||
        familiesFromMetadata({
          base_model: baseModel.replace(/^qwen\s+2\.1$/i, "Qwen-Image 2.1"),
        }) ||
        [],
      ...(pick("role", provider?.role) ? { role: pick("role", provider?.role) } : {}),
      triggers: fields.triggers || list(provider?.trainedWords),
      strength:
        fields.strength ||
        (range
          ? Object.fromEntries(
              (["default", "min", "max", "step"] as const)
                .filter((part) => Number.isFinite(range[part]))
                .map((part) => [part, range[part]]),
            )
          : {}),
      ...(fields.tags?.length ? { tags: fields.tags } : {}),
      ...(pick("negative") ? { negative: pick("negative") } : {}),
      description: pick("description", text(provider?.description, 10000)) || "",
      ...(pick("note", text(provider?.note, 500))
        ? { note: pick("note", text(provider?.note, 500)) }
        : {}),
      ...(pick("guidance") ? { guidance: pick("guidance") } : {}),
      ...(fields.hidden ? { hidden: true } : {}),
      ...(fields.unavailableReason ? { unavailableReason: fields.unavailableReason } : {}),
      ...(pick("compatibility", provider?.compatibility)
        ? { compatibility: pick("compatibility", provider?.compatibility) }
        : {}),
      // Unknown until a source or an administrator says: null, never assumed safe.
      uncensored:
        typeof fields.uncensored === "boolean"
          ? fields.uncensored
          : typeof provider?.uncensored === "boolean"
            ? provider.uncensored
            : null,
      licence: fields.licence || { name: "", commercial: null, restrictions: [] },
      source: fields.source || source,
      // Provider metadata wins for links, then the manifest's address.
      links: {
        ...linksFrom(manifest?.url),
        ...providerLinks,
        ...fields.links,
      },
      origin,
      ...(edit?.aiDrafted ? { aiDrafted: true } : {}),
      editedAt: edit?.editedAt || current.migratedAt || "",
      by: edit?.by || (origin === "seed" ? "seed" : ""),
      history: edit?.history || [],
    };
    return entry;
  }

  function rebuild(current: CatalogueState) {
    const keys = new Set([
      ...Object.keys(current.layers.definitions),
      ...Object.keys(current.layers.manifest),
      ...Object.keys(current.edits),
    ]);
    for (const spec of Object.values(current.layers.provider))
      keys.add(safeKey(spec.folder, spec.file));
    keys.delete("");
    current.entries = Object.fromEntries(
      [...keys]
        .filter((key) => !current.edits[key]?.fields?.removed)
        .sort()
        .map((key) => [key, build(key, current)]),
    );
    hashIndex = null;
  }

  /** What syncing would change, without writing: per source, whether it changed and how many keys it holds. */
  function plan() {
    const current = load();
    const read = readSource(manifestFile);
    if (
      !read.signature ||
      read.signature === "unreadable" ||
      read.signature === current.signatures.manifest
    )
      return null;
    const layer = layerFrom(read.value);
    return layer ? { signature: read.signature, layer } : null;
  }

  /**
   * Brings the catalogue up to date with the manifest: a changed manifest replaces its layer, a
   * missing one keeps its last layer. Writes only when something changed. Returns whether it did.
   */
  function sync(options: { dryRun: true }): SyncPlan;
  function sync(options?: { dryRun?: false }): boolean;
  function sync({ dryRun = false }: { dryRun?: boolean } = {}): SyncPlan | boolean {
    const current = load();
    const change = plan();
    const first = !fs.existsSync(file);
    if (dryRun)
      return {
        changed: change ? ["manifest"] : [],
        counts: change ? { manifest: Object.keys(change.layer).length } : {},
      };
    if (!change && !first) return false;
    if (change) {
      current.layers.manifest = change.layer;
      current.signatures.manifest = change.signature;
    }
    current.migratedAt ||= new Date().toISOString();
    rebuild(current);
    current.syncedAt = new Date().toISOString();
    writeJsonFile(file, current);
    return true;
  }

  /** Re-syncs at most every `throttleMs`; 0 checks the manifest on every read. */
  const fresh = (throttleMs = 0) => {
    if (!throttleMs || Date.now() - checkedAt >= throttleMs) {
      checkedAt = Date.now();
      sync();
    }
    return load();
  };

  /** The boot migration: logs its dry run, then syncs. Safe to run on every start. */
  function migrate() {
    const preview = sync({ dryRun: true });
    if (preview.changed.length)
      log.info?.(
        `Catalogue: merging ${preview.changed.map((name) => `${name} (${preview.counts[name]})`).join(", ")} into library/catalogue.json; the manifest stays as it is.`,
      );
    return sync();
  }

  /**
   * Changes one entry as Studio (`origin` admin, import, ai or chat), keeping the previous edit
   * values in its history (last 20) so the change can be undone. A null field clears an edit.
   */
  function edit(
    key: string,
    patch: unknown,
    { by = "", origin = "admin", aiDrafted = false, provenance = false } = {},
  ) {
    const { folder, file: name } = splitCatalogueKey(key);
    if (!safeKey(folder, name))
      throw new Error("A catalogue key is folder/file, in a model folder.");
    if (!editOrigins.has(origin)) throw new Error("Choose who made the change.");
    const clean = cleanCataloguePatch(patch, { provenance: provenance && origin !== "admin" });
    const current = fresh();
    const previous = current.edits[key] || { fields: {}, history: [] };
    const fields = { ...previous.fields };
    const undo: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(clean)) {
      undo[field] = Object.hasOwn(previous.fields, field) ? previous.fields[field] : null;
      if (value === null) delete fields[field];
      else fields[field] = value;
    }
    const at = new Date().toISOString();
    current.edits[key] = {
      fields,
      origin,
      by: String(by || ""),
      editedAt: at,
      ...(aiDrafted ? { aiDrafted: true } : {}),
      history: [...previous.history, { at, by: String(by || ""), patch: undo }].slice(
        -historyLimit,
      ),
    };
    place(current, key);
    hashIndex = null;
    writeJsonFile(file, current);
    return { entry: current.entries[key], previous: undo };
  }

  /** The provider download spec recorded under `id`, or null. */
  function download(id: string) {
    const { provider } = load().layers;
    return Object.hasOwn(provider, id) ? provider[id] : null;
  }

  /** Records a provider download's spec under its id; its file's entry gains the provider details. */
  function rememberDownload(spec: ProviderDownload) {
    const current = load();
    current.layers.provider[spec.id] = structuredClone(spec);
    const key = safeKey(spec.folder, spec.file);
    if (key) place(current, key);
    hashIndex = null;
    writeJsonFile(file, current);
  }

  /** Undoes the newest change to an entry, recorded as a change of its own. */
  function undo(key: string, { by = "" } = {}) {
    const current = fresh();
    const previous = current.edits[key];
    const last = previous?.history?.at(-1);
    if (!last) throw new Error("That entry has no change to undo.");
    const fields = { ...previous.fields };
    for (const [field, value] of Object.entries(last.patch)) {
      if (value === null) delete fields[field];
      else fields[field] = value;
    }
    current.edits[key] = {
      ...previous,
      fields,
      by: String(by || ""),
      editedAt: new Date().toISOString(),
      history: previous.history.slice(0, -1),
    };
    place(current, key);
    hashIndex = null;
    writeJsonFile(file, current);
    return current.entries[key];
  }

  /** Clears AI-Drafted on an entry (an administrator reviewed it). */
  function approve(key: string, { by = "" } = {}) {
    const current = fresh();
    if (!current.edits[key]?.aiDrafted) return current.entries[key] || null;
    const { aiDrafted: _drafted, ...rest } = current.edits[key];
    current.edits[key] = { ...rest, by: String(by || ""), editedAt: new Date().toISOString() };
    place(current, key);
    writeJsonFile(file, current);
    return current.entries[key];
  }

  const entries = ({ throttleMs = 0 } = {}) => fresh(throttleMs).entries;
  const entry = (key: string) => entries()[key] || null;
  /** Catalogue keys whose recorded SHA-256 is `hex`. */
  function byHash(hex: unknown) {
    const current = fresh(1000);
    if (!hashIndex) {
      hashIndex = new Map();
      for (const [key, item] of Object.entries(current.entries))
        if (item.sha256) hashIndex.set(item.sha256, [...(hashIndex.get(item.sha256) || []), key]);
    }
    return hashIndex.get(sha(hex)) || [];
  }

  /**
   * The LoRA view in the old shapes lora/info.ts reads, so /api/loras/info keeps its response:
   * `sources` as the provider layer holds them (by download id), `catalogue` by LoRA name as the
   * definitions with Studio's edits over them.
   */
  function loraView() {
    const current = fresh();
    const catalogue: Record<string, ReturnType<typeof rawFromEdit>> = {};
    for (const key of new Set([
      ...Object.keys(current.layers.definitions),
      ...Object.keys(current.edits),
    ])) {
      const { folder, file: name } = splitCatalogueKey(key);
      if (folder !== "loras") continue;
      catalogue[name] = rawFromEdit({
        ...current.layers.definitions[key],
        ...current.edits[key]?.fields,
      });
    }
    return { sources: current.layers.provider, catalogue };
  }

  return {
    file,
    sync,
    migrate,
    entries,
    entry,
    byHash,
    edit,
    undo,
    approve,
    download,
    rememberDownload,
    loraView,
    manifestFile: () => manifestFile,
    plan: () => sync({ dryRun: true }),
  };
}

const stores = new Map<string, ReturnType<typeof createCatalogueStore>>();
/** The shared store for a data folder: one writer per catalogue file. */
export function catalogueStore(options: StoreOptions = {}) {
  const dir = options.dataDir || currentDataDir();
  const existing = stores.get(dir);
  if (existing) return existing;
  const store = createCatalogueStore({ ...options, dataDir: dir });
  stores.set(dir, store);
  return store;
}
