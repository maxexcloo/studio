/**
 * Library › Profiles › Download All: Studio's live profiles, guides and model manifest as one archive
 * in the seed repository's layout (`ai/`), so a person can unpack it there, review the diff and
 * commit it. Studio never writes Git itself.
 *
 *   profiles/<id>.json    every profile file Studio holds, exactly as on disk
 *   prompting.json        the guide store without its `meta`
 *   models.json           the restore manifest, when there is one
 *   EXPORT.json           what changed, each item's origin and the unreviewed AI drafts
 *
 * Each export is also kept under `<data>/exports/<stamp>.zip` (the 20 newest), and records the
 * hashes it held so the next one can say what changed since.
 */
import fs from "node:fs";
import path from "node:path";
import { buffer } from "node:stream/consumers";

import { ZipFile } from "yazl";

import { writeBytesFile } from "../persistence/json-store.ts";
import { hashOf, validId } from "./store.ts";

type Hashes = Record<string, string>;
type Revision = {
  version?: number;
  origin?: string;
  by?: string;
  aiDrafted?: boolean;
  seedHash?: string;
  exportedHash?: string;
};
type ArchiveOptions = {
  workflowsDir: string;
  profiles: { metas(): Record<string, Revision> };
  guides: {
    read():
      | (Record<string, unknown> & {
          meta?: Record<string, Revision>;
          packs?: Record<string, { name?: unknown }>;
        })
      | null
      | undefined;
  };
  manifestFile?: string;
  by?: string;
  studioVersion?: string;
  now?: Date;
};
type ProfileSummary = {
  name: string;
  version: number;
  origin: string;
  aiDrafted: boolean;
  by: string;
  changedSinceSeed: boolean;
  changedSinceExport: boolean;
  hash: string;
};
type ExportOptions = ArchiveOptions & {
  dataDir: string;
  profiles: { markExported(hashes: Hashes): void };
  guides: { markExported(hashes: Hashes): void };
};

const exportsKept = 20;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * The bundle's files and summary, without writing anything. `profiles` and `guides` are the
 * profile/store.ts stores, `manifestFile` the restore manifest's path (or '').
 */
export function buildExport({
  workflowsDir,
  profiles,
  guides,
  manifestFile = "",
  by = "",
  studioVersion = "",
  now = new Date(),
}: ArchiveOptions) {
  const files = [];
  const summary: {
    profiles: (ProfileSummary & { id: string })[];
    guides: (ProfileSummary & { packId: string })[];
  } = { profiles: [], guides: [] };
  const metas = profiles.metas();
  let names: string[] = [];
  try {
    names = fs
      .readdirSync(workflowsDir)
      .filter((name) => name.endsWith(".json") && !name.startsWith("."))
      .sort();
  } catch {
    /* No profiles yet. */
  }
  for (const name of names) {
    const id = name.slice(0, -5);
    if (!validId(id)) continue;
    let text;
    try {
      text = fs.readFileSync(path.join(workflowsDir, name), "utf8");
    } catch {
      continue;
    }
    const meta = metas[id] || {};
    const hash = hashOf(text);
    let label = id;
    try {
      const raw = JSON.parse(text);
      label = String(raw?.studio?.name || id);
    } catch {
      /* Exported as it is. */
    }
    files.push({ name: `profiles/${name}`, body: text, date: now });
    summary.profiles.push({
      id,
      name: label,
      version: meta.version || 0,
      origin: meta.origin || "seed",
      aiDrafted: meta.aiDrafted === true,
      by: meta.by || "",
      changedSinceSeed: !meta.seedHash || meta.seedHash !== hash,
      changedSinceExport: meta.exportedHash !== hash,
      hash,
    });
  }
  const store = guides.read();
  if (store) {
    const { meta = {}, ...config } = store;
    files.push({ name: "prompting.json", body: json(config), date: now });
    for (const [packId, pack] of Object.entries(config.packs || {})) {
      const item = meta[packId] || {};
      const hash = hashOf(pack);
      summary.guides.push({
        packId,
        name: String(pack?.name || packId),
        version: item.version || 0,
        origin: item.origin || "seed",
        aiDrafted: item.aiDrafted === true,
        by: item.by || "",
        changedSinceSeed: !item.seedHash || item.seedHash !== hash,
        changedSinceExport: item.exportedHash !== hash,
        hash,
      });
    }
  }
  if (manifestFile) {
    try {
      files.push({
        name: "models.json",
        body: fs.readFileSync(manifestFile, "utf8"),
        date: now,
      });
    } catch {
      /* No manifest to export. */
    }
  }
  const strip = <T extends { hash: string }>({ hash: _hash, ...item }: T) => item;
  const report = {
    format: 2,
    layout: "ai",
    exportedAt: now.toISOString(),
    by: String(by || ""),
    studioVersion,
    adopt:
      "Unpack into ai/, review the diff and commit it. Profiles marked aiDrafted are unreviewed: approve them in Studio first, or commit them knowing they are drafts.",
    changed: {
      profiles: summary.profiles.filter((item) => item.changedSinceExport).map((item) => item.id),
      guides: summary.guides.filter((item) => item.changedSinceExport).map((item) => item.packId),
    },
    unreviewed: {
      profiles: summary.profiles.filter((item) => item.aiDrafted).map((item) => item.id),
      guides: summary.guides.filter((item) => item.aiDrafted).map((item) => item.packId),
    },
    profiles: summary.profiles.map(strip),
    guides: summary.guides.map(strip),
  };
  files.push({ name: "EXPORT.json", body: json(report), date: now });
  return {
    files,
    report,
    hashes: {
      profiles: Object.fromEntries(summary.profiles.map((item) => [item.id, item.hash])),
      guides: Object.fromEntries(summary.guides.map((item) => [item.packId, item.hash])),
    },
  };
}

/** Builds the archive, keeps it under `<data>/exports` and records what it held. */
export async function writeExport({ dataDir, ...options }: ExportOptions) {
  const now = options.now || new Date();
  const built = buildExport({ ...options, now });
  const zip = new ZipFile();
  for (const { body, name, date } of built.files)
    zip.addBuffer(Buffer.from(body), name, { compress: false, mtime: date });
  zip.end();
  const archive = await buffer(zip.outputStream);
  const name = `studio-profiles-${now.toISOString().replace(/[:.]/g, "-")}.zip`;
  const dir = path.join(dataDir, "exports");
  writeBytesFile(path.join(dir, name), archive, { mode: 0o600 });
  try {
    const kept = fs
      .readdirSync(dir)
      .filter((file) => /^studio-profiles-.*\.zip$/.test(file))
      .sort();
    for (const old of kept.slice(0, Math.max(0, kept.length - exportsKept)))
      fs.rmSync(path.join(dir, old), { force: true });
  } catch {
    /* Pruned next time. */
  }
  options.profiles.markExported(built.hashes.profiles);
  options.guides.markExported(built.hashes.guides);
  return { name, archive, report: built.report };
}
