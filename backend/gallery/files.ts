import fs from "node:fs";
import path from "node:path";

import sharp from "sharp";

import { sharedRequests } from "../http/shared-requests.ts";
import { dataDir } from "../persistence/data-dir.ts";
import { galleryKey } from "../persistence/gallery-rows.ts";
import { mediaParams, mediaPath } from "../persistence/media-paths.ts";

export type GalleryFile = NonNullable<Parameters<typeof galleryKey>[0]> & { type?: unknown };
type FolderListing = {
  statAt: number;
  readAt: number;
  mtimeMs: number;
  names: Set<string> | null;
};

/** Imported image paths are derived from the provider ID, never supplied paths. */
export function importedImageFile(item?: GalleryFile | null) {
  const id = /^civitai:([1-9]\d*)$/.exec(String(item?.id || ""))?.[1];
  return id && item?.url === `/api/presets/${id}/media`
    ? path.join(dataDir, "imported-images", `${id}.${item.type === "video" ? "mp4" : "png"}`)
    : "";
}

// Every gallery page checks its outputs still exist, so a stat per item would
// mean hundreds of blocking calls per request. Each folder's listing is read
// once instead, and read again when the folder's modified time changes (a file
// was added or deleted, e.g. in Finder or Explorer).
const folderListings = new Map<string, FolderListing>();
const listingRecheckMs = 1000;
const listingMaxAgeMs = 60_000;
const caseInsensitiveFs = process.platform === "darwin" || process.platform === "win32";
const listedName = (name: string) => (caseInsensitiveFs ? name.toLowerCase() : name);

const shareListing = sharedRequests<string, Set<string> | null>();

function folderListing(dir: string, cooperative: boolean) {
  const now = Date.now();
  const cached = folderListings.get(dir);
  if (cached && now - cached.statAt < listingRecheckMs) return cached.names;
  const remember = (mtimeMs: number, files: string[] | null) => {
    const latest = folderListings.get(dir);
    if (latest && latest !== cached) return latest.names;
    const names = files && new Set(caseInsensitiveFs ? files.map(listedName) : files);
    if (folderListings.size > 500) folderListings.clear();
    folderListings.set(dir, { statAt: now, readAt: now, mtimeMs, names });
    return names;
  };
  const unchanged = (stat: fs.Stats) => {
    // A listing read within 2 s of the folder's last change may predate another write in that tick.
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.readAt - stat.mtimeMs > 2000 &&
      now - cached.readAt < listingMaxAgeMs
    ) {
      cached.statAt = now;
      return true;
    }
    return false;
  };
  if (cooperative)
    return shareListing(dir, async () => {
      const stat = await fs.promises.stat(dir).catch(() => null);
      if (!stat?.isDirectory()) return remember(-1, null);
      if (cached && unchanged(stat)) return cached.names;
      const files = await fs.promises.readdir(dir).catch(() => null);
      return remember(stat.mtimeMs, files);
    });
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    return remember(-1, null);
  }
  if (!stat.isDirectory()) return remember(-1, null);
  if (cached && unchanged(stat)) return cached.names;
  let files: string[] | null = null;
  try {
    files = fs.readdirSync(dir);
  } catch {}
  return remember(stat.mtimeMs, files);
}

// Outputs this server just recorded as finished. A folder listing can lag
// behind a new file (it is re-read at most once a second, and a network or
// synced folder's own listing can trail by more), and a page or the reference
// picker built in that window left the new image out. These are checked on
// the file itself for a while instead.
const freshOutputs = new Map<string, number>();
const freshOutputMs = 10 * 60 * 1000;
export function markFreshOutputs(items: Iterable<GalleryFile>) {
  const now = Date.now();
  for (const item of items) {
    const key = galleryKey(item);
    if (key) freshOutputs.set(key, now);
  }
  if (freshOutputs.size > 500)
    for (const [key, at] of freshOutputs) if (now - at > freshOutputMs) freshOutputs.delete(key);
}

export function hasExistingOutputFile(item?: GalleryFile | null): boolean;
export function hasExistingOutputFile(
  item: GalleryFile | null | undefined,
  cooperative: boolean,
): boolean | Promise<boolean>;
export function hasExistingOutputFile(item?: GalleryFile | null, cooperative = false) {
  if (!item || typeof item !== "object") return true;
  const media = mediaParams(item.url);
  // Anything but a media URL is ComfyUI's to serve; Studio cannot see it.
  if (!media) return true;
  const file = mediaPath(media.filename, media.subfolder);
  if (!file) return false;
  const listed = (names: Set<string> | null) => {
    if (names?.has(listedName(path.basename(file)))) return true;
    const freshAt = freshOutputs.get(galleryKey(item));
    if (!freshAt || Date.now() - freshAt >= freshOutputMs) return false;
    return cooperative
      ? fs.promises.access(file).then(
          () => true,
          () => false,
        )
      : fs.existsSync(file);
  };
  const names = folderListing(path.dirname(file), cooperative);
  return names instanceof Promise ? names.then(listed) : listed(names);
}

/** A saved output's own size, read from its file (sharp for an image, ffmpeg otherwise); null when unreadable. */
export async function outputFileSize(file: string, type?: string) {
  if (type === "image")
    return sharp(file)
      .metadata()
      .catch(() => null);
  const { probeVideo } = await import("./video-previews.ts");
  return probeVideo(file);
}
