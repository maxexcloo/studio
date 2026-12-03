/**
 * Versioned generation profiles and prompting guides, owned by Studio.
 *
 * Profiles stay where they are (`<data>/workflows/<id>.json`, read by custom-workflows.ts); every
 * change becomes an immutable version under `<data>/history/profiles/<id>/<n>.json`, and
 * `<data>/workflows/.studio-meta.json` records each profile's current version, origin, AI-Drafted
 * marker and who saved it.
 *
 * Guides live in `<data>/guides/prompting.json`: the prompting.json schema (families, packs,
 * profiles, variants, negatives) plus `meta.<packId>`. Pack versions go under
 * `<data>/history/guides/<packId>/<n>.json`; the bindings (`families`, `profiles`, `variants`,
 * `negatives`) are versioned together as `_bindings`, an id no pack can have. The store is the only
 * source of guides. Studio is the only writer of live profiles and guides; Library › Profiles ›
 * Export backs them up.
 *
 * Origins: "seed" (a sample profile or an older seed), "studio" (an administrator in Studio), "ai"
 * (assistant drafts) and "chat" (MCP admin tools). An AI-drafted save sets aiDrafted; an
 * administrator's edit or Approve clears it. Each store has one writer (this module) and writes
 * atomically (json-store.ts).
 */
import fs from "node:fs";
import path from "node:path";

import { digest, isObject } from "../domain/values.ts";
import { loadMcpPrompting } from "../mcp/prompting.js";
import { currentDataDir } from "../persistence/data-dir.ts";
import { readJsonFile, writeJsonFile } from "../persistence/json-store.ts";
import { logger } from "../runtime/crash-log.ts";

const versionOrigins = ["seed", "studio", "ai", "chat"] as const;
type Origin = (typeof versionOrigins)[number];
type Edit = { by?: string; origin?: Origin; aiDrafted?: boolean; note?: string };
type GuideEdit = Edit & { baseHash?: string };
type VersionDetails = {
  version: number;
  at: string;
  by: string;
  origin: Origin;
  aiDrafted: boolean;
  hash: string;
  note?: string;
};
type Revision = {
  version?: number;
  by?: string;
  origin?: Origin;
  aiDrafted?: boolean;
  editedAt?: string;
  seedHash?: string;
  exportedHash?: string;
  approvedAt?: string;
  approvedBy?: string;
};
type ProfileVersion = VersionDetails & { id: string; text: string };
type GuidePack = Record<string, unknown>;
type GuideBinding = { pack?: string; variant?: string; mode?: string };
type Bindings = {
  families: Record<string, Record<string, string>>;
  negatives: Record<string, Record<string, unknown>>;
  profiles: Record<string, GuideBinding>;
  variants: Record<string, Record<string, unknown>>;
};
type GuideConfig = Partial<Bindings> & {
  packs?: Record<string, GuidePack>;
  meta?: Record<string, Revision>;
  [key: string]: unknown;
};
type GuideVersion = VersionDetails & { packId: string; pack?: GuidePack; bindings?: Bindings };
type ProfileOptions = { dataDir?: string; workflowsDir?: string };
type GuideOptions = { dataDir?: string };
type PromptingProfile = { id?: string; family?: string; kind?: string; prompting?: unknown };
export const validId = (id: unknown) =>
  /^[a-z0-9][a-z0-9._-]{0,79}$/.test(String(id || "")) && !String(id).includes("..");
const validPackId = (id: unknown) =>
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(String(id || "")) && !String(id).includes("..");
export const hashOf = (value: unknown) =>
  digest(typeof value === "string" ? value : JSON.stringify(value));
const stamp = () => new Date().toISOString();
const notFound = (message: string) => Object.assign(new Error(message), { status: 404 });
export const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });

function readObject(file: string, recover = true) {
  try {
    const value: unknown = recover ? readJsonFile(file) : JSON.parse(fs.readFileSync(file, "utf8"));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** Version numbers kept in a history folder, ascending. */
export function versionsIn(dir: string) {
  try {
    return fs
      .readdirSync(dir)
      .map((name) => /^(\d+)\.json$/.exec(name)?.[1])
      .filter(Boolean)
      .map(Number)
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/** Writes version `n` once; an existing version is never replaced. */
export function writeVersion(dir: string, n: number, record: unknown) {
  const file = path.join(dir, `${n}.json`);
  if (fs.existsSync(file)) throw conflict(`Version ${n} already exists.`);
  writeJsonFile(file, record, { mode: 0o600 });
}

/* ------------------------------------------------------------ Profiles */

export function createProfileStore({
  dataDir = currentDataDir(),
  workflowsDir = path.join(dataDir, "workflows"),
}: ProfileOptions = {}) {
  const metaFile = path.join(workflowsDir, ".studio-meta.json");
  const historyDir = (id: string) => path.join(dataDir, "history", "profiles", id);
  const readMeta = () => (readObject(metaFile) ?? {}) as Record<string, Revision>;

  function latest(id: string) {
    const versions = versionsIn(historyDir(id));
    if (!versions.length) return null;
    return readJsonFile(path.join(historyDir(id), `${versions.at(-1)}.json`)) as ProfileVersion;
  }

  /**
   * Records `text` as the profile's next version, unless it is already the latest. Returns the
   * version record (the existing one when unchanged).
   */
  function record(
    id: string,
    text: unknown,
    {
      by = "",
      origin = "studio",
      aiDrafted = false,
      at = stamp(),
      note = "",
    }: Edit & { at?: string } = {},
  ) {
    if (!validId(id)) throw notFound("That profile was not found.");
    if (!versionOrigins.includes(origin)) throw new Error("Choose who made the change.");
    const body = String(text ?? "");
    const hash = hashOf(body);
    const previous = latest(id);
    const meta = readMeta();
    if (previous?.hash === hash) return previous;
    const version = (previous?.version || 0) + 1;
    const entry = {
      id,
      version,
      at,
      by: String(by || origin),
      origin,
      aiDrafted: Boolean(aiDrafted),
      hash,
      ...(note ? { note } : {}),
      text: body,
    };
    writeVersion(historyDir(id), version, entry);
    const current = meta[id] || {};
    meta[id] = {
      ...current,
      version,
      origin,
      aiDrafted: Boolean(aiDrafted),
      editedAt: at,
      by: entry.by,
      seedHash: current.seedHash || (origin === "seed" ? hash : ""),
      exportedHash: current.exportedHash || "",
    };
    if (origin === "seed") meta[id].seedHash = hash;
    writeJsonFile(metaFile, meta);
    return entry;
  }

  /** Every version of a profile, newest first, without their text. */
  function versions(id: string) {
    if (!validId(id)) throw notFound("That profile was not found.");
    return versionsIn(historyDir(id))
      .reverse()
      .map((n) => {
        const { text: _text, ...rest } = readJsonFile(
          path.join(historyDir(id), `${n}.json`),
        ) as ProfileVersion;
        return rest;
      });
  }

  function version(id: string, n: number | string) {
    const file = path.join(historyDir(id), `${Number(n)}.json`);
    if (!validId(id) || !Number.isSafeInteger(Number(n)) || !fs.existsSync(file))
      throw notFound("That profile version was not found.");
    return readJsonFile(file) as ProfileVersion;
  }

  /** Clears AI-Drafted on the current version (an administrator reviewed it). */
  function approve(id: string, { by = "" }: Pick<Edit, "by"> = {}) {
    const meta = readMeta();
    if (!meta[id]) throw notFound("That profile was not found.");
    if (!meta[id].aiDrafted) return meta[id];
    meta[id] = { ...meta[id], aiDrafted: false, approvedAt: stamp(), approvedBy: String(by || "") };
    writeJsonFile(metaFile, meta);
    return meta[id];
  }

  /** Records what an export held (`{id: hash}`), so the next export can say what changed since. */
  function markExported(hashes: Record<string, string>) {
    const meta = readMeta();
    let changed = false;
    for (const [id, hash] of Object.entries(hashes))
      if (meta[id] && meta[id].exportedHash !== hash) {
        meta[id] = { ...meta[id], exportedHash: hash };
        changed = true;
      }
    if (changed) writeJsonFile(metaFile, meta);
  }

  const meta = (id: string) => readMeta()[id] || null;

  /** Whether Studio has ever held this profile (any version), so a seed never brings back one it removed. */
  const known = (id: string) => versionsIn(historyDir(id)).length > 0 || Boolean(readMeta()[id]);

  return {
    metaFile,
    record,
    versions,
    version,
    approve,
    markExported,
    known,
    meta,
    metas: readMeta,
  };
}

/* ------------------------------------------------------------ Guides */

const bindingSections = ["families", "negatives", "profiles", "variants"] as const;
const bindingsId = "_bindings";
const versionedId = (id: string) => id === bindingsId || validPackId(id);
const bindingsOf = (store: Partial<Bindings>): Bindings =>
  Object.fromEntries(
    bindingSections.map((key) => [key, isObject(store[key]) ? store[key] : {}]),
  ) as Bindings;

/** A pack is a plain object of guidance; the store adds nothing to it. */
function cleanPack(pack: unknown) {
  if (!isObject(pack)) throw new Error("A guide pack is a JSON object.");
  if (pack.modes !== undefined && !isObject(pack.modes))
    throw new Error("A guide pack's modes are an object.");
  return structuredClone(pack);
}

export function createGuideStore({ dataDir = currentDataDir() }: GuideOptions = {}) {
  const file = path.join(dataDir, "guides", "prompting.json");
  const historyDir = (packId: string) => path.join(dataDir, "history", "guides", packId);
  const read = () => readObject(file) as GuideConfig | null;

  /** Throws unless the MCP loader reads `store`; run before a version is recorded or the store replaced. */
  function check(store: GuideConfig) {
    const { meta: _meta, ...config } = store;
    const checked = path.join(path.dirname(file), ".check-prompting.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(checked, JSON.stringify(config));
    try {
      const prompting = loadMcpPrompting(checked);
      const workflowsDir = path.join(dataDir, "workflows");
      if (fs.existsSync(workflowsDir))
        for (const name of fs.readdirSync(workflowsDir)) {
          if (!name.endsWith(".json") || name.startsWith(".")) continue;
          const meta = readObject(path.join(workflowsDir, name), false)?.studio as
            | { id?: string; family?: string; kind?: string }
            | undefined;
          if (!meta) continue;
          prompting({
            id: `custom:${meta.id || name.slice(0, -5)}`,
            family: meta.family || "custom",
            kind: meta.kind === "video" ? "video" : "image",
          });
        }
    } finally {
      fs.rmSync(checked, { force: true });
    }
  }

  function writeStore(store: GuideConfig) {
    check(store);
    writeJsonFile(file, store);
  }

  function addVersion(
    store: GuideConfig & { meta: Record<string, Revision> },
    packId: string,
    pack: GuidePack | Bindings,
    {
      by,
      origin,
      aiDrafted = false,
      note = "",
      field = "pack",
    }: Edit & {
      origin: Origin;
      field?: "bindings" | "pack";
    },
  ) {
    const hash = hashOf(pack);
    const versions = versionsIn(historyDir(packId));
    const version = (versions.at(-1) || 0) + 1;
    const at = stamp();
    writeVersion(historyDir(packId), version, {
      packId,
      version,
      at,
      by: String(by || origin),
      origin,
      aiDrafted: Boolean(aiDrafted),
      hash,
      ...(note ? { note } : {}),
      [field]: pack,
    });
    const current = store.meta[packId] || {};
    store.meta[packId] = {
      version,
      origin,
      aiDrafted: Boolean(aiDrafted),
      editedAt: at,
      by: String(by || origin),
      seedHash: origin === "seed" ? hash : current.seedHash || "",
      exportedHash: current.exportedHash || "",
    };
  }

  /** One pack with its meta and hash, for an edit's base. */
  function pack(packId: string) {
    const store = read();
    if (!store?.packs?.[packId]) throw notFound("That guide was not found.");
    return {
      packId,
      pack: store.packs[packId],
      hash: hashOf(store.packs[packId]),
      meta: store.meta?.[packId] || null,
    };
  }

  /**
   * Saves a pack as a new version. `baseHash` (the pack's hash when opened) refuses a stale edit;
   * an AI draft sets aiDrafted, any other save clears it. A new packId adds a pack.
   */
  function save(
    packId: string,
    value: unknown,
    { by = "", origin = "studio", aiDrafted = false, baseHash = "" }: GuideEdit = {},
  ) {
    if (!validPackId(packId)) throw new Error("Choose a valid guide id.");
    if (!versionOrigins.includes(origin)) throw new Error("Choose who made the change.");
    const saved = read();
    const store = { ...saved, packs: { ...saved?.packs }, meta: { ...saved?.meta } };
    if (baseHash && store.packs[packId] && hashOf(store.packs[packId]) !== baseHash)
      throw conflict(
        "This guide changed since you opened it. Reload it, then make your edit again.",
      );
    const next = cleanPack(value);
    if (
      store.packs[packId] &&
      hashOf(store.packs[packId]) === hashOf(next) &&
      Boolean(store.meta[packId]?.aiDrafted) === Boolean(aiDrafted)
    )
      return pack(packId);
    store.packs[packId] = next;
    check(store);
    addVersion(store, packId, next, { by, origin, aiDrafted });
    writeStore(store);
    return pack(packId);
  }

  /**
   * Removes a pack when `baseHash` is its current hash and no profile binding or family uses it
   * (409 otherwise). Its versions stay, the last holding it, so reverting to that version restores it.
   */
  function remove(packId: string, { by = "", origin = "studio", baseHash = "" }: GuideEdit = {}) {
    const saved = read();
    if (!saved?.packs?.[packId]) throw notFound("That guide was not found.");
    const hash = hashOf(saved.packs[packId]);
    if (baseHash !== hash)
      throw conflict("This guide changed since you opened it. Reload it, then remove it again.");
    const store = { ...saved, packs: saved.packs, meta: { ...saved.meta } };
    const users = [
      ...Object.entries(store.profiles || {})
        .filter(([, binding]) => binding?.pack === packId)
        .map(([id]) => id),
      ...Object.entries(store.families || {}).flatMap(([family, kinds]) =>
        Object.entries(kinds || {})
          .filter(([, id]) => id === packId)
          .map(([kind]) => `the ${family} family (${kind})`),
      ),
    ];
    if (users.length)
      throw conflict(
        `This guide is still used by ${users.join(", ")}. Bind them to another guide first, then remove it.`,
      );
    const last = versionsIn(historyDir(packId)).at(-1);
    if (
      !last ||
      (readJsonFile(path.join(historyDir(packId), `${last}.json`)) as GuideVersion).hash !== hash
    )
      addVersion(store, packId, store.packs[packId], { by, origin, note: "Before removing" });
    delete store.packs[packId];
    delete store.meta[packId];
    writeStore(store);
    return { removed: packId };
  }

  function versions(packId: string) {
    if (!versionedId(packId)) throw notFound("That guide was not found.");
    return versionsIn(historyDir(packId))
      .reverse()
      .map((n) => {
        const {
          pack: _pack,
          bindings: _bindings,
          ...rest
        } = readJsonFile(path.join(historyDir(packId), `${n}.json`)) as GuideVersion;
        return rest;
      });
  }

  function version(packId: string, n: number | string) {
    const target = path.join(historyDir(packId), `${Number(n)}.json`);
    if (!versionedId(packId) || !Number.isSafeInteger(Number(n)) || !fs.existsSync(target))
      throw notFound("That guide version was not found.");
    return readJsonFile(target) as GuideVersion;
  }

  /** Restores an earlier version as a new version (history only grows). */
  function revert(
    packId: string,
    n: number | string,
    { by = "", baseHash = "", origin = "studio" }: GuideEdit = {},
  ) {
    const old = version(packId, n);
    return save(packId, old.pack, { by, origin, baseHash });
  }

  /** The profile bindings with their hash (an edit's base) and meta. */
  function bindings() {
    const store = read() || {};
    const value = bindingsOf(store);
    return {
      bindings: value,
      hash: hashOf(value),
      meta: store.meta?.[bindingsId] || null,
    };
  }

  /**
   * Writes `next` bindings as a new version, as `save` does for a pack; the bindings before the
   * first version are recorded first, so revert can always go back. Unchanged is a no-op.
   */
  function writeBindings(
    saved: GuideConfig,
    next: Bindings,
    { by, origin, aiDrafted, note = "" }: Edit & { origin: Origin },
  ) {
    const store = { ...saved, meta: { ...saved.meta } };
    // Studio's own moves (a drafted profile's binding, Combine Backends) keep the review state.
    aiDrafted ??= store.meta[bindingsId]?.aiDrafted === true;
    if (
      hashOf(next) === hashOf(bindingsOf(store)) &&
      Boolean(store.meta[bindingsId]?.aiDrafted) === Boolean(aiDrafted)
    )
      return bindings();
    check({ ...store, ...next });
    if (!versionsIn(historyDir(bindingsId)).length)
      addVersion(store, bindingsId, bindingsOf(store), {
        by: "seed",
        origin: "seed",
        note: "Before the first edit",
        field: "bindings",
      });
    Object.assign(store, structuredClone(next));
    addVersion(store, bindingsId, next, {
      by,
      origin,
      aiDrafted,
      note,
      field: "bindings",
    });
    writeStore(store);
    return bindings();
  }

  /**
   * Replaces the bindings (`{families, negatives, profiles, variants}`, each an object) as a new
   * version; a section `value` leaves out keeps its current entries, so restoring a version from
   * before the family map keeps it. `baseHash` refuses a stale edit; an AI draft sets aiDrafted,
   * any other save clears it.
   */
  function saveBindings(
    value: unknown,
    { by = "", origin = "studio", aiDrafted = false, baseHash = "", note = "" }: GuideEdit = {},
  ) {
    if (!versionOrigins.includes(origin)) throw new Error("Choose who made the change.");
    if (!isObject(value) || bindingSections.some((key) => !isObject(value[key] ?? {})))
      throw new Error(
        "Guide bindings are an object of families, negatives, profiles and variants objects.",
      );
    const store = read();
    if (!store) throw notFound("There are no guides yet.");
    if (baseHash && hashOf(bindingsOf(store)) !== baseHash)
      throw conflict(
        "These guide bindings changed since you opened them. Reload them, then make your edit again.",
      );
    return writeBindings(store, bindingsOf({ ...bindingsOf(store), ...value }), {
      by,
      origin,
      aiDrafted: Boolean(aiDrafted),
      note,
    });
  }

  /** Restores an earlier version of the bindings as a new version. */
  function revertBindings(
    n: number | string,
    { by = "", baseHash = "", origin = "studio" }: GuideEdit = {},
  ) {
    return saveBindings(version(bindingsId, n).bindings, {
      by,
      origin,
      baseHash,
    });
  }

  /**
   * Removes every binding, variant and negatives entry keyed by one of `profileIds`
   * (`custom:<id>`), and copies `from`'s binding and negatives to `to` where `to` has none, as a new
   * version: Combine Backends gives the combined profile its default backend's and drops the ids it
   * merged.
   */
  function moveProfileBindings(
    { remove = [], from = "", to = "" }: { remove?: string[]; from?: string; to?: string },
    { by = "", note = "" }: Pick<Edit, "by" | "note"> = {},
  ) {
    const store = read();
    if (!store) return bindings();
    const next = structuredClone(bindingsOf(store));
    if (from && to)
      for (const key of ["profiles", "negatives"] as const)
        if (isObject(next[key][from]) && !Object.hasOwn(next[key], to))
          next[key][to] = structuredClone(next[key][from]);
    for (const key of bindingSections) for (const id of remove) delete next[key][id];
    return writeBindings(store, next, { by, origin: "studio", note });
  }

  function approve(packId: string, { by = "", baseHash = "" }: GuideEdit = {}) {
    const store = read();
    if (!store?.meta?.[packId]) throw notFound("That guide was not found.");
    const value = packId === bindingsId ? bindingsOf(store) : store.packs?.[packId];
    if (baseHash && baseHash !== hashOf(value))
      throw conflict(
        "These guide settings changed since you opened them. Reload before approving.",
      );
    if (!store.meta[packId].aiDrafted) return store.meta[packId];
    store.meta[packId] = {
      ...store.meta[packId],
      aiDrafted: false,
      approvedAt: stamp(),
      approvedBy: String(by || ""),
    };
    writeJsonFile(file, store);
    return store.meta[packId];
  }

  /**
   * Which pack guides a profile (`{id, family, kind}`), as loadMcpPrompting picks it: the
   * profile's own binding, else its family's pack for its kind. Null without one.
   */
  function resolve(profile: PromptingProfile = {}, store = read()) {
    const candidate = store?.profiles?.[profile.id ?? ""];
    const binding = isObject(candidate) ? candidate : null;
    const packId = binding?.pack ?? store?.families?.[profile.family ?? ""]?.[profile.kind ?? ""];
    if (!packId || !store?.packs?.[packId]) return null;
    return {
      packId,
      source: binding?.pack ? "profile" : "family",
      ...(binding?.variant ? { variant: binding.variant } : {}),
      ...(binding?.mode ? { mode: binding.mode } : {}),
    };
  }

  /** Binds a profile (`custom:<id>`) to a pack, as a drafted profile's guide. */
  function bind(profileId: string, packId: string) {
    const store = read();
    if (!store?.packs?.[packId]) throw notFound("That guide was not found.");
    if (!/^[a-z0-9][a-z0-9._:-]{0,119}$/i.test(String(profileId || "")))
      throw new Error("Choose a valid model ID.");
    const next = structuredClone(bindingsOf(store));
    next.profiles[profileId] = { pack: packId };
    writeBindings(store, next, {
      by: "assistant",
      origin: "ai",
      note: `Bound ${profileId} to ${packId}`,
    });
  }

  /** Records what an export held, so the next export can say what changed since. */
  function markExported(hashes: Record<string, string>) {
    const store = read();
    if (!store?.meta) return;
    let changed = false;
    for (const [packId, hash] of Object.entries(hashes))
      if (store.meta[packId] && store.meta[packId].exportedHash !== hash) {
        store.meta[packId] = { ...store.meta[packId], exportedHash: hash };
        changed = true;
      }
    if (changed) writeJsonFile(file, store);
  }

  /** The configuration file the guide loader reads: the store once it exists, else none. */
  const configFile = () => (fs.existsSync(file) ? file : "");

  return {
    file,
    pack,
    save,
    versions,
    version,
    revert,
    remove,
    approve,
    resolve,
    bind,
    bindings,
    saveBindings,
    revertBindings,
    moveProfileBindings,
    markExported,
    configFile,
    read,
  };
}

/**
 * The guide resolver (loadMcpPrompting) over the guide store, reloaded whenever the store changes,
 * so a saved guide applies without a restart. A store that fails to load keeps the last good guides.
 */
export function livePrompting({
  dataDir = currentDataDir(),
  log = logger,
}: GuideOptions & { log?: Partial<Pick<typeof logger, "warn">> } = {}) {
  const store = createGuideStore({ dataDir });
  let loaded: ReturnType<typeof loadMcpPrompting> | null = null;
  let signature: string | null = null;
  const current = () => {
    const target = store.configFile();
    let next = "";
    try {
      const stat = target ? fs.statSync(target) : null;
      next = stat ? `${target}:${stat.size}:${stat.mtimeMs}` : "";
    } catch {
      next = "";
    }
    if (loaded && next === signature) return loaded;
    try {
      loaded = loadMcpPrompting(target);
      signature = next;
    } catch (error) {
      if (!loaded) throw error;
      log.warn?.(
        `[guides] Kept the previous prompting guides: ${error instanceof Error ? error.message : String(error)}`,
      );
      signature = next;
    }
    return loaded;
  };
  current();
  return (profile: PromptingProfile) => current()(profile);
}

const profileStores = new Map<string, ReturnType<typeof createProfileStore>>();
const guideStores = new Map<string, ReturnType<typeof createGuideStore>>();
/** The shared stores for a data folder: one writer per file. */
export function profileStore(options: ProfileOptions = {}) {
  const key = options.dataDir || currentDataDir();
  const existing = profileStores.get(key);
  if (existing) return existing;
  const store = createProfileStore({ ...options, dataDir: key });
  profileStores.set(key, store);
  return store;
}
export function guideStore(options: GuideOptions = {}) {
  const key = options.dataDir || currentDataDir();
  const existing = guideStores.get(key);
  if (existing) return existing;
  const store = createGuideStore({ ...options, dataDir: key });
  guideStores.set(key, store);
  return store;
}
