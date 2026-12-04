import fs from "node:fs";
import path from "node:path";

import { accountOutputSubfolder } from "../account/account-ownership.ts";
import { outputFolderName } from "../domain/data-names.ts";
import { isInside } from "../domain/paths.ts";
import { dataDir } from "./data-dir.ts";

/**
 * Studio-owned media storage. With it, ComfyUI is a worker: each finished output
 * is fetched over its HTTP API into this folder and ComfyUI's copy is removed
 * (media-store.ts). Gallery URLs keep ComfyUI's shape with `type=media`:
 * `/comfy/view?filename=…&subfolder=…&type=media`, so owner subfolders, caches
 * and parsers carry over, but such a file is only ever served from here.
 */

export const mediaType = "media";
/** A data folder's media folder: STUDIO_MEDIA_DIR, else its `media`. */
const mediaRootFor = (directory: string) =>
  path.resolve(process.env.STUDIO_MEDIA_DIR || path.join(directory, "media"));
export const mediaRoot = mediaRootFor(dataDir);

/** The owner's media folder: the account's own subfolder, or the studio's. */
export function mediaSubfolder(ownerId = "") {
  return ownerId ? accountOutputSubfolder(ownerId) : outputFolderName;
}

/** What an output can be: images, videos and sound. Anything else is never served. */
export const outputMediaPattern =
  /\.(png|jpe?g|webp|gif|avif|bmp|tiff?|mp4|webm|mov|mkv|m4v|flac|mp3|wav|ogg|opus|m4a|aac)$/i;
/** The output files that are videos. */
export const videoPattern = /\.(mp4|webm|mov|mkv|m4v)$/i;
const inDotFolder = (subfolder: string) =>
  String(subfolder || "")
    .split(/[\\/]/)
    .some((part) => part.startsWith("."));

// A few folders hold every file, so each is resolved once (gallery pages check thousands of files).
const mediaFolders = new Map<string, string | null>();
function mediaFolder(subfolder: string) {
  let folder = mediaFolders.get(subfolder);
  if (folder !== undefined) return folder;
  const resolved = path.resolve(mediaRoot, subfolder);
  folder =
    !inDotFolder(subfolder) &&
    !path.isAbsolute(subfolder) &&
    isInside(mediaRoot, resolved, { orSame: true })
      ? resolved
      : null;
  if (mediaFolders.size >= 1000) mediaFolders.clear();
  mediaFolders.set(subfolder, folder);
  return folder;
}

/** Where a media file lives (or would live); null for anything outside the media folder or in a dot folder. */
export function mediaPath(filename: unknown, subfolder: unknown = "") {
  if (
    !filename ||
    filename !== path.basename(String(filename)) ||
    /[\\/]/.test(String(filename)) ||
    !outputMediaPattern.test(String(filename))
  )
    return null;
  const folder = mediaFolder(String(subfolder || ""));
  return folder && `${folder}${path.sep}${filename}`;
}

/** An existing media file, checked on its real path so a symlink cannot lead outside; null otherwise. */
export function mediaFile(filename: unknown, subfolder: unknown = "") {
  const file = mediaPath(filename, subfolder);
  if (!file) return null;
  try {
    if (!isInside(fs.realpathSync(mediaRoot), fs.realpathSync(file))) return null;
    return fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** A gallery URL's media file reference, or null when it is not a Studio media URL. */
export function mediaParams(url: unknown) {
  const value = String(url || "");
  if (
    !value.startsWith("/comfy/view?") &&
    !value.startsWith("/comfy/thumb?") &&
    !value.startsWith("/comfy/video-preview?")
  )
    return null;
  const params = new URLSearchParams(value.slice(value.indexOf("?") + 1));
  if (params.get("type") !== mediaType) return null;
  return { filename: params.get("filename") || "", subfolder: params.get("subfolder") || "" };
}

export function isMediaUrl(url: unknown) {
  return Boolean(mediaParams(url));
}

export function mediaUrls(filename: string, subfolder: string) {
  const query = new URLSearchParams({ filename, subfolder, type: mediaType }).toString();
  return { url: `/comfy/view?${query}`, thumbnailUrl: `/comfy/thumb?${query}` };
}
