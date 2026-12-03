import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import sharp from "sharp";

import { displayEdge } from "../shared/media.ts";
import {
  comfyFileUrl,
  localOutputFile,
  noteComfyFetchError,
  noteComfyReachable,
} from "./comfy/comfy.js";
import { digest } from "./domain/values.ts";
import { dataDir } from "./persistence/data-dir.ts";
import { writeBytesFileAsync } from "./persistence/json-store.ts";
import { mediaType } from "./persistence/media-paths.ts";
import { logEvent } from "./runtime/crash-log.ts";

// Small on-demand cache of downscaled previews for the gallery grid, so a LAN client
// only has to pull a full-resolution image when it actually opens the viewer.
const thumbnailDir = path.join(dataDir, ".thumbnails");
/*
 * The grid's thumbnail, and the viewer's display copy: a WebP of the whole
 * picture up to a size no screen needs more of at fit or 1:1, a fraction of
 * the original PNG's bytes. The viewer asks for the original only past it.
 */
const RENDITIONS = {
  thumb: { longestEdge: 512, quality: 72 },
  preset: { longestEdge: 768, quality: 80 },
  display: { longestEdge: displayEdge, quality: 80 },
};
const renditionOf = (size) => RENDITIONS[size] || RENDITIONS.thumb;
const pending = new Map();

/**
 * How many thumbnails are built at once. A screen of the gallery can ask for
 * a hundred at the same moment (stacks ask for several each), and every build
 * decodes the full image, often fetched from ComfyUI first: all at once that
 * is a memory spike here and a flood of /view requests there. Cached
 * thumbnails don't wait; only building does.
 */
const BUILD_SLOTS = 4;
let building = 0;
const waiting = [];
export function buildStats() {
  return { building, waiting: waiting.length };
}
async function inSlot(work) {
  // A freed slot is handed straight to the next in line, still counted, so a
  // caller arriving in between can never take it too and make five.
  if (building < BUILD_SLOTS) building += 1;
  else await new Promise((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else building -= 1;
  }
}

/*
 * Which cached files each output has, read from the folder once and then kept
 * up to date here. Finding an output's thumbnail, or clearing out its older
 * ones after a build, then looks at that output's few files instead of
 * listing a cache of tens of thousands on every build.
 */
let cacheIndex = null;
const keyOfName = (name) =>
  name.endsWith(".webp") && name.includes("-") ? name.slice(0, name.indexOf("-")) : "";
function indexed() {
  if (cacheIndex) return cacheIndex;
  cacheIndex = new Map();
  let names = [];
  try {
    names = fs.readdirSync(thumbnailDir);
  } catch {
    /* No cache yet. */
  }
  for (const name of names) indexAdd(name);
  return cacheIndex;
}
function indexAdd(name) {
  const key = keyOfName(name);
  if (!key || !cacheIndex) return;
  if (!cacheIndex.has(key)) cacheIndex.set(key, new Set());
  cacheIndex.get(key).add(name);
}
function indexRemove(name) {
  const names = cacheIndex?.get(keyOfName(name));
  if (!names) return;
  names.delete(name);
  if (!names.size) cacheIndex.delete(keyOfName(name));
}

/*
 * The cache is capped (2 GB).
 * When it grows past that, the thumbnails used longest ago go first, down to
 * 80%, so a sweep does not run again for the next few images. Anything served
 * in the last 15 minutes counts as in use (an open gallery page) and stays;
 * a removed thumbnail is simply made again when it is next asked for.
 */
export const cacheLimitBytes = 2048 * 1024 * 1024;
const inUseMs = 15 * 60 * 1000;
const sweepEveryMs = 10 * 60 * 1000;
// When each thumbnail was last served by this server. The file's access time
// (set now and then, see noteUsed) carries that over a restart.
const lastUsed = new Map();
const touchEveryMs = 60 * 60 * 1000;
let lastSweepAt = 0;
let sweeping = null;

function noteUsed(file) {
  const now = Date.now();
  const previous = lastUsed.get(file) || 0;
  lastUsed.set(file, now);
  if (now - previous < touchEveryMs) return;
  // Keep the modified time: it tells a newer thumbnail of the same image from an older one.
  fs.promises
    .stat(file)
    .then((stat) => fs.promises.utimes(file, new Date(now), stat.mtime))
    .catch(() => {});
}

/**
 * Trims the cache to `limitBytes` if it is over, oldest use first, never a
 * thumbnail used within `recentMs`. Resolves to what it removed.
 */
export async function sweepThumbnails({
  dir = thumbnailDir,
  limitBytes = cacheLimitBytes,
  now = Date.now(),
  recentMs = inUseMs,
} = {}) {
  let names = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return { removed: 0, freedBytes: 0, totalBytes: 0 };
  }
  const entries = [];
  let totalBytes = 0;
  for (const name of names) {
    if (!name.endsWith(".webp")) continue;
    const file = path.join(dir, name);
    try {
      const stat = await fs.promises.stat(file);
      totalBytes += stat.size;
      entries.push({
        file,
        size: stat.size,
        usedAt: Math.max(stat.atimeMs, stat.mtimeMs, lastUsed.get(file) || 0),
      });
    } catch {
      // Removed meanwhile.
    }
  }
  if (totalBytes <= limitBytes) return { removed: 0, freedBytes: 0, totalBytes };
  const target = limitBytes * 0.8;
  let removed = 0;
  let freedBytes = 0;
  entries.sort((a, b) => a.usedAt - b.usedAt);
  for (const entry of entries) {
    if (totalBytes - freedBytes <= target || now - entry.usedAt < recentMs) break;
    try {
      await fs.promises.rm(entry.file, { force: true });
      lastUsed.delete(entry.file);
      if (dir === thumbnailDir) indexRemove(path.basename(entry.file));
      removed += 1;
      freedBytes += entry.size;
    } catch {
      // The next sweep tries again.
    }
  }
  return { removed, freedBytes, totalBytes: totalBytes - freedBytes };
}

/** Starts a sweep unless one ran in the last few minutes. */
function maybeSweep() {
  const now = Date.now();
  if (sweeping || now - lastSweepAt < sweepEveryMs) return;
  lastSweepAt = now;
  sweeping = sweepThumbnails()
    .then(({ removed, freedBytes }) => {
      if (removed)
        logEvent(
          `Thumbnail cache: removed ${removed} older thumbnails (${Math.round(freedBytes / 1e6)} MB).`,
        );
    })
    .catch(() => {})
    .finally(() => {
      sweeping = null;
    });
}

// A cache that grew past the cap before there was one is trimmed soon after start.
setTimeout(maybeSweep, 60_000).unref?.();

// Folding the resize settings into the key means changing longestEdge/quality
// naturally starts a fresh cache generation instead of serving stale-sized files.
function cacheKey(filename, subfolder, type, size, worker = "") {
  const { longestEdge, quality } = renditionOf(size);
  const address =
    type === mediaType
      ? `${type}:${subfolder}:${filename}:${longestEdge}:${quality}`
      : JSON.stringify([type, worker, subfolder, filename, longestEdge, quality]);
  return crypto.createHash("sha1").update(address).digest("hex");
}

function cachePath(key, sourceHash) {
  return path.join(thumbnailDir, `${key}-${sourceHash}.webp`);
}

// The ETag names the rendition as well as the source, so a browser holding another size refetches.
const cached = (file) => ({ file, etag: `"${path.basename(file, ".webp")}"` });

async function remoteBytes(filename, subfolder, type, worker) {
  try {
    const response = await fetch(comfyFileUrl({ filename, subfolder, type, worker }), {
      signal: AbortSignal.timeout(15000),
    });
    noteComfyReachable(worker);
    return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
  } catch (error) {
    noteComfyFetchError(worker, error);
    return null;
  }
}

async function buildLocal(key, source, size) {
  if (!source) return null;
  const stat = await fs.promises.stat(source).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!stat) return null;
  const sourceHash = digest(`local:${stat.size}:${stat.mtimeMs}`);
  const file = cachePath(key, sourceHash);
  if (fs.existsSync(file)) return cached(file);
  return inSlot(() => writeThumbnail(key, sourceHash, source, size));
}

function buildRemote(key, filename, subfolder, type, size, worker) {
  // ComfyUI does not consistently provide an ETag. Hash the bytes to detect reused filenames.
  return inSlot(async () => {
    const source = await remoteBytes(filename, subfolder, type, worker);
    if (!source) return null;
    const sourceHash = digest(source);
    const file = cachePath(key, sourceHash);
    if (fs.existsSync(file)) return cached(file);
    return writeThumbnail(key, sourceHash, source, size);
  });
}

async function writeThumbnail(key, sourceHash, source, size = "thumb") {
  const file = cachePath(key, sourceHash);
  const { longestEdge, quality } = renditionOf(size);
  // .rotate() turns a phone photo (a library image) upright by its EXIF
  // orientation, which WebP doesn't carry; outputs have none and are unchanged.
  const resized = await sharp(source)
    .rotate()
    .resize({ width: longestEdge, height: longestEdge, fit: "inside", withoutEnlargement: true })
    .webp({ quality })
    .toBuffer();

  await fs.promises.mkdir(thumbnailDir, { recursive: true, mode: 0o700 });
  await writeBytesFileAsync(file, resized, { durable: false });
  const name = path.basename(file);
  // Best-effort: drop any earlier cached thumbnail for this resource under a stale ETag.
  for (const entry of [...(indexed().get(key) || [])]) {
    if (entry === name) continue;
    // Synchronous, so the stale file is gone by the time the new one is served.
    try {
      fs.rmSync(path.join(thumbnailDir, entry), { force: true });
      indexRemove(entry);
    } catch {
      /* next build retries */
    }
  }
  indexAdd(name);
  lastUsed.set(file, Date.now());
  maybeSweep();
  return cached(file);
}

// Use the on-disk identity for concurrent builds so they cannot disagree about which
// source to read or delete as an older version.
function findOrBuild(key, build) {
  if (pending.has(key)) return pending.get(key);
  const promise = build().finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}

export async function getThumbnail(filename, subfolder, type, size = "thumb", worker = "") {
  const result = await warmThumbnail(filename, subfolder, type, size, worker);
  if (result) noteUsed(result.file);
  return result;
}

export async function getFileThumbnail(source, size) {
  const key = cacheKey(source, "", "file", size);
  const result = await findOrBuild(key, () => buildLocal(key, source, size));
  if (result) noteUsed(result.file);
  return result;
}

/** Builds an output's thumbnail ahead of its first view (media-warmup.ts); unlike a request, not a use. */
export function warmThumbnail(
  filename,
  subfolder = "",
  type = "output",
  size = "thumb",
  worker = "",
) {
  const key = cacheKey(filename, subfolder, type, size, worker);
  return findOrBuild(key, () =>
    type === mediaType
      ? buildLocal(key, localOutputFile(filename, subfolder, type), size)
      : buildRemote(key, filename, subfolder, type, size, worker),
  );
}

/** The filename, subfolder, type and worker a /comfy/view or /comfy/thumb URL names, or null. */
export function viewParams(url = "") {
  const text = String(url || "");
  if (!/^\/comfy\/(view|thumb)\?/.test(text)) return null;
  const params = new URLSearchParams(text.slice(text.indexOf("?") + 1));
  const filename = params.get("filename") || "";
  return filename
    ? {
        filename,
        subfolder: params.get("subfolder") || "",
        type: params.get("type") || "output",
        worker: params.get("worker") || "",
      }
    : null;
}
