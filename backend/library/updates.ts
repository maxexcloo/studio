/**
 * Update checks (design §4, Updates; Decision 4): a daily check, and Check Updates on demand,
 * for installed catalogue entries with a Civitai model or a Hugging Face file. An update shows
 * as Update Available (and puts a dot on the Library's dock icon); nothing downloads on its own.
 *
 * Update downloads the new file under its own name. Once it is installed and verified, the
 * catalogue entry and every profile that named the old file move to the new one. If nothing
 * references the old file any more (no profile, no saved preset), the old file is removed
 * through the worker model API; otherwise it stays, and the update says what still uses it.
 *
 * Early-access versions aren't offered. Paid versions are never downloaded: they show with the
 * reason and the newest free version, when there is one, to update to instead.
 *
 * State lives in the `library-updates` document in studio.sqlite:
 *   {checkedAt, byEntry: {key: {state: available|current|error, latest?, freeAlternative?, note, checkedAt}},
 *    applied: {key: {downloadId, from, to, state: downloading|kept|removed|failed, note, startedAt, finishedAt?}}}
 */
import path from "node:path";

import { civitaiFileSpec, civitaiModelFiles } from "../civitai/import.js";
import type { hfRevision } from "../hf-access.ts";
import { currentDataDir } from "../persistence/data-dir.ts";
import { readRuntimeDocument, writeRuntimeDocument } from "../persistence/runtime.ts";
import { logger } from "../runtime/crash-log.ts";
import { civitaiAvailability } from "./availability.js";
import { splitCatalogueKey } from "./catalogue.js";
import { shareFamily } from "./offers.ts";
import {
  type CivitaiFile,
  type CivitaiModel,
  type CivitaiVersion,
  civitaiLinks,
} from "./sources.ts";

type Source = {
  modelId?: number;
  path?: string;
  provider?: string;
  repo?: string;
  revision?: string;
  versionId?: number;
};
type FileLocation = { bytes?: number; file: string; folder: string; sha256: string };
type CatalogueEntry = Record<string, unknown> & {
  baseModel?: string;
  file: string;
  sha256?: string;
  source?: Source;
};
type DownloadSpec = FileLocation & { id: string; label?: string; url: string; sourceUrl?: string };
type Choice = {
  baseModel?: string;
  bytes?: number;
  file: string;
  name: string;
  path?: string;
  revision?: string;
  spec?: DownloadSpec;
  trainedWords?: string[];
  unavailable?: { reason: string; note: string };
  url: string;
  versionId?: number;
};
type Update = {
  checkedAt?: string;
  checkingCopy?: boolean;
  freeAlternative?: Choice;
  latest?: Choice;
  note: string;
  state: "available" | "current" | "error";
};
type AppliedUpdate = {
  by?: string;
  downloadId: string;
  finishedAt?: string;
  from: FileLocation;
  newKey?: string;
  note: string;
  startedAt: string;
  state: "downloading" | "failed" | "kept" | "removed";
  to: FileLocation & Omit<Choice, "spec" | "unavailable">;
};
type UpdateState = {
  applied: Record<string, AppliedUpdate>;
  byEntry: Record<string, Update>;
  checkedAt: string;
};
type FamiliesOf = (base: string) => readonly string[];
type HfMetadata = Awaited<ReturnType<typeof hfRevision>>;
type CopyCheck = { sha256?: string; status: string };
type Download = { id: string; status: string; error?: string };
type ApplyOptions = { alternative?: boolean; by?: string };
type CheckerOptions = {
  catalogue: {
    entries: () => Record<string, CatalogueEntry>;
    edit: (
      key: string,
      patch: Record<string, unknown>,
      options: { by: string; origin: "import"; provenance?: boolean },
    ) => unknown;
  };
  dataDir?: string;
  downloads?: () => { active: Download | null; queued?: Download[]; recent?: Download[] };
  familiesOf?: FamiliesOf;
  hfMetadata: (repo: string) => Promise<HfMetadata>;
  inspect: (
    want: FileLocation,
    options: { verify: boolean },
  ) => Promise<{ status: string; unverified?: boolean }>;
  installed?: () => Promise<Set<string>>;
  json: (path: string) => Promise<CivitaiModel | null>;
  log?: Pick<typeof logger, "warn">;
  now?: () => number;
  references?: (file: FileLocation) => Promise<string[]>;
  removeFile: (file: FileLocation) => Promise<{ reachable?: boolean } | undefined>;
  repoint?: (from: FileLocation, to: FileLocation) => Promise<string[]> | string[];
  startDownload: (spec: DownloadSpec) => Promise<{ id?: string } | undefined>;
  verifyCopies?: (keys: Set<string>) => Promise<Map<string, CopyCheck>>;
};

export const dailyMs = 24 * 60 * 60 * 1000;
const checkLimit = 300;
const iso = (at: number) => new Date(at).toISOString();

// Precision and format words in version names: creators often publish "V6 BF16" and "V6 INT8"
// as separate versions of one release.
const variantWord =
  /^(bf16|fp16|fp32|fp8|e4m3fn|e5m2|fp8e4m3fn|fp8e5m2|int8|int4|nf4|nvfp4|mxfp4|fp4|gguf|safetensors?|pruned|full|q\d+(k)?(s|m|l|\d)?)$/;
const releaseOf = (version: CivitaiVersion) =>
  String(version.name || "")
    .toLowerCase()
    .split(/[^a-z0-9.]+/)
    .filter((word) => word && !variantWord.test(word.replaceAll("_", "")))
    .join(" ");
const precisionOf = (file: CivitaiFile) => String(file.metadata?.fp || "").toLowerCase();
const variantOf = (file: CivitaiFile) =>
  `${precisionOf(file)}|${path.extname(file.name).toLowerCase()}`;
const publishedAt = (version: CivitaiVersion) =>
  Date.parse(version.publishedAt || version.createdAt || "");

/**
 * The newest same-family Civitai release above the installed one, in the installed file's precision
 * and format. Versions of the installed release (another precision of it) are variants, not updates.
 */
export function civitaiUpdate(
  entry: CatalogueEntry,
  model: CivitaiModel | null,
  { familiesOf = () => [], now = Date.now() }: { familiesOf?: FamiliesOf; now?: number } = {},
): Update {
  const versions = Array.isArray(model?.modelVersions) ? model.modelVersions : [];
  const at = versions.findIndex((item) => item.id === entry.source?.versionId);
  if (!model || at < 0)
    return { state: "error", note: "The installed version is no longer listed on Civitai." };
  const installed = versions[at];
  const families = familiesOf(entry.baseModel || installed.baseModel || "");
  const shell = { name: model.name, type: model.type, mode: model.mode, nsfw: model.nsfw };
  const filesOf = (version: CivitaiVersion): CivitaiFile[] =>
    civitaiModelFiles({ ...version, model: shell });
  const installedFiles = filesOf(installed);
  const mine =
    installedFiles.find((file) => file.hashes?.SHA256?.toLowerCase() === entry.sha256) ||
    installedFiles.find((file) => file.primary) ||
    installedFiles[0];
  const variant = mine && precisionOf(mine) ? variantOf(mine) : "";
  const release = releaseOf(installed);
  const installedAt = publishedAt(installed);
  const newer = versions.filter((item, index) => {
    const candidateAt = publishedAt(item);
    const newerThanInstalled = candidateAt && installedAt ? candidateAt > installedAt : index < at;
    if (
      releaseOf(item) === release ||
      !newerThanInstalled ||
      !shareFamily(families, familiesOf(item.baseModel || "")) ||
      (!families.length && item.baseModel && item.baseModel !== installed.baseModel)
    )
      return false;
    // Early-access releases aren't offered until anyone can download them.
    const access = civitaiAvailability(
      { ...item, modelId: model.id, model: shell },
      filesOf(item)[0] || {},
      { now },
    );
    return access.available || access.reason !== "early-access";
  });
  const describe = (version: CivitaiVersion, file: CivitaiFile): Choice => {
    const full = { ...version, modelId: model.id, model: shell };
    const access = civitaiAvailability(full, file, { now });
    const spec = civitaiFileSpec(full, file, { now });
    return {
      versionId: version.id,
      name: String(version.name || version.id),
      file: file.name,
      bytes: Number(file.sizeKB || 0) * 1024,
      baseModel: String(version.baseModel || ""),
      url: civitaiLinks(model.id, version.id).civitaiCom,
      trainedWords: (Array.isArray(version.trainedWords) ? version.trainedWords : [])
        .map(String)
        .slice(0, 30),
      ...(spec
        ? { spec }
        : {
            unavailable: access.available
              ? { reason: "no-checksum", note: "Civitai publishes no SHA-256 for this file." }
              : { reason: access.reason, note: access.note },
          }),
    };
  };
  const matching = (version: CivitaiVersion) => {
    const files = filesOf(version);
    return variant
      ? files.find((file) => variantOf(file) === variant)
      : files.find((file) => file.primary) || files[0];
  };
  const newest = newer.find((version) => filesOf(version).length);
  if (!newest) return { state: "current", note: "" };
  const offers = newer
    .map((version) => ({ version, file: matching(version) }))
    .filter((offer): offer is { version: CivitaiVersion; file: CivitaiFile } =>
      Boolean(offer.file),
    );
  const candidates = offers.map((offer) => describe(offer.version, offer.file));
  const latest =
    candidates[offers.findIndex((offer) => releaseOf(offer.version) === releaseOf(newest))];
  const installedName = installed.name || "the installed version";
  if (!latest) {
    const precisions =
      [
        ...new Set(
          newer
            .filter((version) => releaseOf(version) === releaseOf(newest))
            .flatMap((version) => filesOf(version).map(precisionOf))
            .filter(Boolean),
        ),
      ]
        .join(", ")
        .toUpperCase() || "other precisions";
    const own = precisionOf(mine).toUpperCase();
    const free = candidates.find((item) => item.spec);
    const primary = filesOf(newest).find((file) => file.primary) || filesOf(newest)[0];
    return {
      state: "available",
      latest: {
        ...describe(newest, primary),
        spec: undefined,
        unavailable: { reason: "precision", note: `${newest.name} comes only in ${precisions}.` },
      },
      ...(free ? { freeAlternative: free } : {}),
      note: `${newest.name} is newer than ${installedName} but comes only in ${precisions}${free ? `; ${free.name} is in ${own}` : ""}.`,
    };
  }
  const free = latest.unavailable ? candidates.find((item) => item.spec) : null;
  return {
    state: "available",
    latest,
    ...(free ? { freeAlternative: free } : {}),
    note: latest.unavailable
      ? `${latest.name} ${latest.unavailable.reason === "paid" ? "is paid" : latest.unavailable.reason === "early-access" ? "is in early access" : "can't be downloaded"}${free ? `; ${free.name} is free` : ""}.`
      : `${latest.name} is newer than ${installedName}.`,
  };
}

/** A Hugging Face file changed upstream: its pinned path has another checksum on main. */
export function hfUpdate(entry: CatalogueEntry, metadata: HfMetadata | null): Update {
  const filePath = entry.source?.path;
  const sibling = (Array.isArray(metadata?.siblings) ? metadata.siblings : []).find(
    (item) => item?.rfilename === filePath,
  );
  if (!sibling || !filePath || !entry.source)
    return { state: "error", note: "The file is no longer in the repository." };
  const hash = sibling.lfs?.sha256 || "";
  const sha256 = /^[a-f0-9]{64}$/i.test(hash) ? hash.toLowerCase() : "";
  const revision = metadata?.sha;
  if (!sha256 || !revision || !/^[a-f0-9]{40}$/i.test(revision))
    return { state: "error", note: "Hugging Face publishes no checksum for this file." };
  if (!entry.sha256 || sha256 === entry.sha256) return { state: "current", note: "" };
  const base = path.posix.basename(entry.file);
  const extension = path.posix.extname(base);
  // The new file gets its own name, so the old one stays until the new one verifies: the installed
  // name (which model detection reads) with the revision in place of an earlier update's.
  const stem = base.slice(0, -extension.length).replace(/-[a-f0-9]{7}$/, "");
  const file = `${stem}-${revision.slice(0, 7)}${extension}`;
  const repo = entry.source.repo;
  const url = `https://huggingface.co/${repo}/resolve/${revision}/${filePath.split("/").map(encodeURIComponent).join("/")}`;
  const bytes = Number(sibling.lfs?.size || sibling.size || 0);
  return {
    state: "available",
    note: `The repository has a new revision of ${base}.`,
    latest: {
      revision,
      name: revision.slice(0, 7),
      file,
      path: filePath,
      bytes,
      url: `https://huggingface.co/${repo}/blob/${revision}/${filePath}`,
      spec: {
        id: `hf:${repo}:${revision}:${filePath}`,
        file,
        folder: "",
        label: base,
        url,
        sha256,
        bytes,
        sourceUrl: `https://huggingface.co/${repo}/blob/${revision}/${filePath}`,
      },
    },
  };
}

const publicChoice = ({ spec, ...rest }: Choice) => ({ ...rest, downloadable: Boolean(spec) });
/** An update as the browser sees it: no download specs. */
export function publicUpdate(item?: Update | null) {
  if (!item) return null;
  return {
    ...item,
    ...(item.latest ? { latest: publicChoice(item.latest) } : {}),
    ...(item.freeAlternative ? { freeAlternative: publicChoice(item.freeAlternative) } : {}),
  };
}

/**
 * The checker over one data folder. Dependencies are injected so tests run offline:
 *   catalogue                   library/catalogue.js store (entries, edit)
 *   installed()                 Set of installed catalogue keys
 *   verifyCopies(keys)          physical hash status for candidate keys (worker-models.ts)
 *   json(path)                  Civitai API; hfMetadata(repo) the repository's main revision
 *   familiesOf(baseModel)       family ids
 *   startDownload(spec)         library/downloads.js; downloads() model/downloads.js state
 *   inspect(want, {verify})     library/routes.js inspectInstalled
 *   repoint(from, to)           moves profiles from the old file to the new one: their names
 *   references({folder, file})  what still uses a file: ['Profile Flux Dev', …]
 *   removeFile(want)            removes an installed file (the worker model API), checking its hash
 */
export function createUpdateChecker({
  dataDir = currentDataDir(),
  catalogue,
  installed = async () => new Set(),
  verifyCopies = async () => new Map(),
  json,
  hfMetadata,
  familiesOf = () => [],
  startDownload,
  downloads = () => ({ active: null, queued: [], recent: [] }),
  inspect,
  repoint = async () => [],
  references = async () => [],
  removeFile,
  now = Date.now,
  log = logger,
}: CheckerOptions) {
  let state: UpdateState | null = null;
  let checking: ReturnType<typeof summary> | null = null;
  let settling: Promise<void> | null = null;
  const load = () => {
    if (state) return state;
    const saved = readRuntimeDocument(dataDir, "library-updates") as
      | Partial<UpdateState>
      | undefined;
    state = { checkedAt: "", byEntry: {}, applied: {}, ...(typeof saved === "object" && saved) };
    return state;
  };
  const save = () => writeRuntimeDocument(dataDir, "library-updates", load());

  async function latestFor(key: string, entry: CatalogueEntry) {
    const source = entry.source || {};
    if (
      source.provider === "civitai" &&
      Number.isSafeInteger(source.modelId) &&
      Number.isSafeInteger(source.versionId)
    ) {
      const model = await json(`models/${source.modelId}`);
      return civitaiUpdate(entry, model, { familiesOf, now: now() });
    }
    if (source.provider === "hf" && source.repo && source.path) {
      const result = hfUpdate(entry, await hfMetadata(source.repo));
      if (result.latest?.spec) result.latest.spec.folder = splitCatalogueKey(key).folder;
      return result;
    }
    return null;
  }

  /** Checks every installed entry with a source (or just `keys`). One at a time, so providers aren't flooded. */
  async function check({ keys = null }: { keys?: readonly string[] | null } = {}) {
    if (checking) return checking;
    checking = (async () => {
      const current = load();
      const have = await installed();
      const entries = Object.entries(catalogue.entries())
        .filter(
          ([key, entry]) =>
            have.has(key) &&
            (!keys || keys.includes(key)) &&
            ["civitai", "hf"].includes(entry.source?.provider ?? ""),
        )
        .slice(0, checkLimit);
      for (const [key, entry] of entries) {
        if (current.applied[key]?.state === "downloading") continue;
        // A new check replaces a failed update's outcome.
        if (current.applied[key]?.state === "failed") delete current.applied[key];
        try {
          const result = await latestFor(key, entry);
          if (result) current.byEntry[key] = { ...result, checkedAt: iso(now()) };
        } catch (error) {
          current.byEntry[key] = {
            state: "error",
            note: `The check failed: ${(error as Error).message}`,
            checkedAt: iso(now()),
          };
        }
      }
      // Forget entries that are no longer installed.
      for (const key of Object.keys(current.byEntry))
        if (!have.has(key) && !keys) delete current.byEntry[key];
      if (!keys) current.checkedAt = iso(now());
      save();
      return summary(have);
    })().finally(() => {
      checking = null;
    });
    return checking;
  }

  async function offers(have: Set<string> | null) {
    const current = load();
    const entries = Object.entries(current.byEntry).filter(([key]) => !have || have.has(key));
    const choices = new Map<string, { choice: Choice; sha256: string; keys: string[] }>();
    if (have) {
      const candidates = new Map<string, string[]>();
      for (const [key, entry] of Object.entries(catalogue.entries())) {
        if (!entry.sha256 || !have.has(key)) continue;
        const id = `${splitCatalogueKey(key).folder}/${entry.sha256}`;
        const copies = candidates.get(id);
        if (copies) copies.push(key);
        else candidates.set(id, [key]);
      }
      for (const [key, item] of entries) {
        if (item.state !== "available" || current.applied[key]?.state === "downloading") continue;
        const choice = item.latest?.spec ? item.latest : item.freeAlternative;
        if (!choice?.spec?.sha256) continue;
        const folder = choice.spec.folder || splitCatalogueKey(key).folder;
        const keys = candidates.get(`${folder}/${choice.spec.sha256}`);
        if (keys?.length) choices.set(key, { choice, keys, sha256: choice.spec.sha256 });
      }
    }
    const keys = new Set([...choices.values()].flatMap((item) => item.keys));
    const checks = keys.size ? await verifyCopies(keys).catch(() => new Map()) : new Map();
    const byEntry: Record<string, Update> = {};
    for (const [key, item] of entries) {
      const candidate = choices.get(key);
      if (candidate && current.applied[key]?.state !== "downloading") {
        const { choice, keys, sha256 } = candidate;
        const results = keys.map((key) => checks.get(key));
        if (results.some((result) => result?.sha256 === sha256)) {
          if (choice === item.latest) {
            byEntry[key] = { state: "current", note: "", checkedAt: item.checkedAt };
          } else {
            const { freeAlternative, ...rest } = item;
            byEntry[key] = {
              ...rest,
              note: `${item.latest!.unavailable!.note} ${freeAlternative!.name} is already installed.`,
            };
          }
          continue;
        }
        const checkingCopy = results.some((result) => result?.status === "checking");
        const note = checkingCopy
          ? `Checking the installed copy of ${choice.name}.`
          : results.some((result) => result?.status === "verified")
            ? `An installed copy of ${choice.name} doesn't match the provider's checksum.`
            : `The installed copy of ${choice.name} couldn't be verified.`;
        byEntry[key] = {
          ...item,
          note: `${item.note} ${note}`,
          ...(checkingCopy && { checkingCopy }),
        };
        continue;
      }
      byEntry[key] = item;
    }
    return byEntry;
  }

  /** Reconcile update offers with the observed library, keeping recorded transfer outcomes. */
  async function summary(have?: Set<string> | null) {
    if (have === undefined) have = await installed().catch(() => null);
    const current = load();
    const byEntry = Object.fromEntries(
      Object.entries(await offers(have)).map(([key, item]) => [key, publicUpdate(item)]),
    );
    const applied = Object.fromEntries(
      Object.entries(current.applied).map(([key, record]) => [
        key,
        record.state === "removed" && have?.has(key)
          ? {
              ...record,
              state: "kept",
              note: `Updated to ${record.to.name}. The earlier file is installed.`,
            }
          : record,
      ]),
    );
    return {
      checkedAt: current.checkedAt,
      available: Object.entries(byEntry).filter(
        ([key, item]) => item?.state === "available" && applied[key]?.state !== "downloading",
      ).length,
      byEntry,
      applied,
    };
  }

  async function start(
    key: string,
    item?: Update,
    { alternative = false, by = "" }: ApplyOptions = {},
  ) {
    const current = load();
    if (item?.state !== "available")
      throw new Error("No update is available for that file. Choose Updates › Check first.");
    if (current.applied[key]?.state === "downloading")
      throw new Error("That file is already updating.");
    const choice = alternative ? item.freeAlternative : item.latest;
    if (!choice) throw new Error("That update has no free version.");
    if (!choice.spec)
      throw new Error(choice.unavailable?.note || "That update can't be downloaded.");
    if (item.checkingCopy)
      throw new Error("Studio is checking the installed copy. Try again shortly.");
    const { folder, file: oldFile } = splitCatalogueKey(key);
    const spec = { ...choice.spec, folder: choice.spec.folder || folder };
    if (spec.folder === folder && spec.file === oldFile) {
      const { name, ext } = path.parse(spec.file);
      spec.file = `${name}-${spec.sha256.slice(0, 8)}${ext}`;
    }
    const download = await startDownload(spec);
    const entry = catalogue.entries()[key] || {};
    current.applied[key] = {
      downloadId: download?.id || spec.id,
      by: String(by || ""),
      startedAt: iso(now()),
      state: "downloading",
      note: `Downloading ${choice.name}.`,
      from: { folder, file: oldFile, sha256: entry.sha256 || "" },
      to: {
        folder: spec.folder,
        file: spec.file,
        sha256: spec.sha256,
        bytes: spec.bytes,
        name: choice.name,
        versionId: choice.versionId,
        revision: choice.revision,
        path: choice.path,
        url: choice.url,
        trainedWords: choice.trainedWords,
      },
    };
    save();
    return current.applied[key];
  }

  /** Download an update (or its free alternative) under its own name. */
  async function apply(key: string, options?: ApplyOptions) {
    return start(key, (await offers(await installed()))[key], options);
  }

  /**
   * Update All: applies every available update that downloads for free (the latest version, else
   * its free alternative), skipping those already under way. One that fails to start leaves the
   * rest going and says why.
   */
  async function applyAll({ by = "" } = {}) {
    const current = load();
    const free = (choice?: Choice) => Boolean(choice?.spec);
    let started = 0;
    const failed = [];
    for (const [key, item] of Object.entries(await offers(await installed()))) {
      if (item.state !== "available" || item.checkingCopy) continue;
      if (current.applied[key]?.state === "downloading") continue;
      const alternative = !free(item.latest);
      if (alternative && !free(item.freeAlternative)) continue;
      try {
        await start(key, item, { alternative, by });
        started++;
      } catch (error) {
        failed.push({ key, error: (error as Error).message });
      }
    }
    return { started, failed };
  }

  /**
   * Finishes updates whose download has landed: the catalogue moves to the new file, then the
   * old file is removed when nothing references it (Decision 4), or kept with the reason.
   */
  function settle(have?: Set<string> | null, { waitForDownloads = true } = {}) {
    settling ||= finishDownloads().finally(() => {
      settling = null;
    });
    if (!waitForDownloads) {
      void settling.catch(() => undefined);
      return summary(have);
    }
    return settling.then(() => summary(have));
  }
  async function finishDownloads() {
    const current = load();
    const queue = downloads();
    const running = new Set(
      [queue.active, ...(queue.queued || [])].flatMap((item) => (item ? [item.id] : [])),
    );
    const recent = new Map((queue.recent || []).map((item) => [item.id, item]));
    let changed = false;
    for (const [key, applied] of Object.entries(current.applied)) {
      if (applied.state !== "downloading" || running.has(applied.downloadId)) continue;
      const finished = recent.get(applied.downloadId);
      if (finished && ["failed", "cancelled", "paused"].includes(finished.status)) {
        Object.assign(applied, {
          state: "failed",
          note: finished.error || "The download stopped. Update again to retry.",
          finishedAt: iso(now()),
        });
        changed = true;
        continue;
      }
      const found = await inspect(
        {
          folder: applied.to.folder,
          file: applied.to.file,
          sha256: applied.to.sha256,
          bytes: applied.to.bytes,
        },
        { verify: true },
      ).catch(() => ({ status: "missing", unverified: false }));
      if (found.status !== "installed" || found.unverified) {
        if (found.status === "conflict") {
          Object.assign(applied, {
            state: "failed",
            note: "The new file didn't match its checksum.",
            finishedAt: iso(now()),
          });
          changed = true;
        }
        continue;
      }
      const old = catalogue.entries()[key] || {};
      const newKey = `${applied.to.folder}/${applied.to.file}`;
      const source =
        old.source?.provider === "civitai"
          ? { provider: "civitai", modelId: old.source.modelId, versionId: applied.to.versionId }
          : { ...old.source, revision: applied.to.revision };
      const links =
        source.provider === "civitai"
          ? {
              civitaiCom: applied.to.url,
              civitaiRed: String(applied.to.url).replace("://civitai.com/", "://civitai.red/"),
            }
          : { hf: applied.to.url };
      const patch = {
        ...Object.fromEntries(
          [
            "title",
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
            "guidance",
            "hidden",
            "uncensored",
            "licence",
            "compatibility",
          ]
            .filter((field) => old[field] !== undefined && old[field] !== null && old[field] !== "")
            .map((field) => [field, old[field]]),
        ),
        version: String(applied.to.name || ""),
        sha256: applied.to.sha256,
        ...(applied.to.bytes ? { bytes: applied.to.bytes } : {}),
        source,
        links,
        ...(applied.to.trainedWords?.length ? { triggers: applied.to.trainedWords } : {}),
      };
      try {
        catalogue.edit(newKey, patch, {
          by: applied.by || "update",
          origin: "import",
          provenance: true,
        });
      } catch (error) {
        log.warn?.(`Couldn't move the catalogue entry for ${key}: ${(error as Error).message}`);
      }
      const moved = await Promise.resolve(repoint(applied.from, applied.to)).catch((error) => {
        log.warn?.(`Couldn't move profiles off ${applied.from.file}: ${(error as Error).message}`);
        return [];
      });
      const movedNote = moved.length
        ? ` Moved ${moved.length === 1 ? `the ${moved[0]} profile` : `${moved.length} profiles`} to it.`
        : "";
      const users = await references(applied.from).catch(() => ["an unreadable reference"]);
      if (users.length)
        Object.assign(applied, {
          state: "kept",
          note: `The old file stays: ${users.slice(0, 3).join(", ")}${users.length > 3 ? ` and ${users.length - 3} more` : ""} still use${users.length === 1 ? "s" : ""} it.`,
        });
      else {
        try {
          const removed = await removeFile(applied.from);
          if (removed?.reachable === false) throw new Error("the Model Library is unavailable");
          Object.assign(applied, {
            state: "removed",
            note: `Updated to ${applied.to.name}.${movedNote} The old file was removed.`,
          });
        } catch (error) {
          Object.assign(applied, {
            state: "kept",
            note: `Updated to ${applied.to.name}.${movedNote} The old file couldn't be removed: ${(error as Error).message}`,
          });
        }
      }
      try {
        catalogue.edit(
          key,
          { note: `Replaced by ${applied.to.file}.` },
          { by: "update", origin: "import" },
        );
      } catch {
        /* Only a note. */
      }
      applied.finishedAt = iso(now());
      applied.newKey = newKey;
      current.byEntry[newKey] = { state: "current", note: "", checkedAt: iso(now()) };
      delete current.byEntry[key];
      changed = true;
    }
    if (changed) save();
  }

  return {
    check,
    summary,
    apply,
    applyAll,
    settle,
  };
}
