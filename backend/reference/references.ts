import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import Busboy from "busboy";
import sharp from "sharp";

import { imageMimes } from "../../shared/media.ts";
import { type AccountIdentity, recordBelongsToAccount } from "../account/account-ownership.ts";
import { comfy, comfyFile } from "../comfy/comfy.ts";
import { prepareInputImage } from "../domain/input-image-sizing.ts";
import { mimeExtension, referenceInputName } from "../domain/reference-names.ts";
import { importedImageFile } from "../gallery/files.ts";
import { addGalleryItems, galleryItems, hasGalleryMedia } from "../gallery/store.ts";
import {
  extractFrame,
  extractSoundtrack,
  getComfyVideoPoster,
  probeVideo,
} from "../gallery/video-previews.ts";
import { families } from "../model/family-catalogue.ts";
import { galleryKey } from "../persistence/gallery-rows.ts";
import { writeBytesFileAsync } from "../persistence/json-store.ts";
import {
  mediaFile,
  mediaParams,
  mediaPath,
  mediaRoot,
  mediaSubfolder,
  mediaType,
} from "../persistence/media-paths.ts";
import { uploadedGalleryItem } from "./uploads.ts";

type GalleryMedia = {
  id?: string;
  url?: string;
  filename?: string;
  outputName?: string;
  ownerId?: string;
  type?: string;
  status?: string;
  uploaded?: boolean;
  mime?: string;
  width?: number;
  height?: number;
  size?: number;
  createdAt?: string;
  thumbnailUrl?: string;
  upscaleActive?: boolean;
  upscale?: { status?: string; url?: string; outputName?: string; thumbnailUrl?: string };
  caption?: { text?: unknown };
  hash?: string;
  resultSet?: { id?: unknown; index?: number };
};

type UploadMetadata = Pick<
  Parameters<typeof uploadedGalleryItem>[0],
  | "name"
  | "mime"
  | "source"
  | "prompt"
  | "negative"
  | "model"
  | "settings"
  | "resultSet"
  | "createdAt"
>;
type Upload = Partial<UploadMetadata> &
  ({ file: string; buffer?: Buffer } | { buffer: Buffer; file?: never });
type StreamUpload = { file: string; name: string; mime: string; size: number };
type FrameTime = number | "last";
type ImageBytes = { buffer: Buffer; mime: string; name?: string };
type ReferenceGeneration = {
  family?: string;
  autoResizeInputs?: boolean;
  width?: number;
  height?: number;
  inpaint?: unknown;
};
type Worker = Parameters<typeof comfy>[0];

export const maxUploadBytes = 25 * 1024 * 1024;
export const maxVideoBytes = 200 * 1024 * 1024;
const megabytes = (bytes: number) => Math.round(bytes / 1024 / 1024);
const maxPixels = 80_000_000;
const acceptedMimes = new Set(imageMimes);

function safeName(value = "reference-image") {
  return (
    path
      .basename(String(value || "reference-image"))
      .replace(/[^\w.() -]+/g, "-")
      .slice(0, 180) || "reference-image"
  );
}

function mimeFromName(name = "") {
  if (/\.jpe?g$/i.test(name)) return "image/jpeg";
  if (/\.webp$/i.test(name)) return "image/webp";
  return "image/png";
}

function encodedGalleryId(item: GalleryMedia) {
  return `gallery:${Buffer.from(String(galleryKey(item))).toString("base64url")}`;
}

function galleryAsset(item: GalleryMedia) {
  return {
    id: encodedGalleryId(item),
    source: item.uploaded ? "upload" : "generation",
    name: (item.uploaded ? item.filename : item.outputName || item.filename) || "Generated image",
    mime: item.mime || mimeFromName(item.outputName || item.filename || item.url),
    width: Number(item.width || 0),
    height: Number(item.height || 0),
    size: Number(item.size || 0),
    createdAt: item.createdAt || "",
    // The version on show: the upscale when it is switched on, as a run will use.
    thumbnailUrl:
      (item.upscaleActive && item.upscale?.url
        ? item.upscale.thumbnailUrl || item.upscale.url
        : item.thumbnailUrl) ||
      item.url ||
      "",
    url: item.url || "",
    galleryItemId: item.id,
  };
}

/**
 * Where multipart uploads are written while they arrive: a dot folder in the media folder, never
 * served (media-paths.ts) and on the same disk, so a video is moved into place rather than copied.
 */
const uploadsInFlight = path.join(mediaRoot, ".uploads");
const staleUploadMs = 24 * 60 * 60 * 1000;

/** Removes what a crash left mid-upload; only files a day old, so live uploads are never touched. */
async function sweepUploadsInFlight() {
  const names = await fs.promises.readdir(uploadsInFlight).catch(() => []);
  for (const name of names) {
    const file = path.join(uploadsInFlight, name);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > staleUploadMs)
      await fs.promises.rm(file, { force: true });
  }
}

/** A fetched image or video, streamed to a temporary `file` as readMultipartUpload does. */
export async function readStreamUpload(
  body: ReadableStream<Uint8Array>,
  { name, mime }: { name: string; mime: string },
  limit = maxVideoBytes,
): Promise<StreamUpload> {
  await fs.promises.mkdir(uploadsInFlight, { recursive: true });
  await sweepUploadsInFlight();
  const temporary = path.join(uploadsInFlight, crypto.randomUUID());
  let size = 0;
  try {
    await pipeline(
      body,
      async function* (chunks) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > limit) throw new Error(`Videos can be up to ${megabytes(maxVideoBytes)} MB.`);
          yield chunk;
        }
      },
      fs.createWriteStream(temporary, { mode: 0o600 }),
    );
  } catch (error) {
    await fs.promises.rm(temporary, { force: true });
    throw error;
  }
  return { file: temporary, name: safeName(name), mime, size };
}

/**
 * The `image` field of a multipart upload, an image or a video up to `maxVideoBytes`, streamed to a
 * temporary `file` so no upload is held in memory. saveUpload moves or removes the file.
 */
export async function readMultipartUpload(
  req: IncomingMessage,
): Promise<StreamUpload & { fields: Record<string, string> }> {
  await fs.promises.mkdir(uploadsInFlight, { recursive: true });
  await sweepUploadsInFlight();
  const temporary = path.join(uploadsInFlight, crypto.randomUUID());
  return new Promise((resolve, reject) => {
    let settled = false;
    let found = false;
    let limited = false;
    let name = "reference-image";
    let mime = "";
    let size = 0;
    const fields: Record<string, string> = {};
    let written = Promise.resolve();
    let parser;
    try {
      parser = Busboy({
        headers: req.headers,
        limits: { files: 1, fileSize: maxVideoBytes, fields: 4 },
      });
    } catch (error) {
      reject(
        new Error(`The upload failed: ${error instanceof Error ? error.message : String(error)}`),
      );
      return;
    }
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      written
        .catch(() => {})
        .then(() => fs.promises.rm(temporary, { force: true }))
        .finally(() => reject(error instanceof Error ? error : new Error(String(error))));
    };
    parser.on("file", (field, file, info) => {
      if (field !== "image" || found) {
        file.resume();
        return;
      }
      found = true;
      name = safeName(info.filename);
      mime = String(info.mimeType || "").toLowerCase();
      file.on("limit", () => {
        limited = true;
      });
      file.on("data", (chunk: Buffer) => {
        size += chunk.length;
      });
      written = pipeline(file, fs.createWriteStream(temporary, { mode: 0o600 }));
      written.catch(fail);
    });
    parser.on("field", (field, value) => {
      fields[field] = value;
    });
    parser.on("error", fail);
    parser.on("finish", async () => {
      if (settled) return;
      if (!found) return fail(new Error("Choose an image or video to upload."));
      if (limited || size > maxVideoBytes)
        return fail(new Error(`Videos can be up to ${megabytes(maxVideoBytes)} MB.`));
      try {
        await written;
      } catch (error) {
        return fail(error);
      }
      if (settled) return;
      settled = true;
      resolve({ file: temporary, name, mime, size, fields });
    });
    req.pipe(parser);
  });
}

async function inspectImage(buffer: Buffer, declaredMime = "") {
  const metadata = await sharp(buffer, { limitInputPixels: maxPixels }).metadata();
  const mime =
    metadata.format === "jpeg"
      ? "image/jpeg"
      : metadata.format === "webp"
        ? "image/webp"
        : metadata.format === "png"
          ? "image/png"
          : "";
  if (!mime || !acceptedMimes.has(mime)) throw new Error("Choose a PNG, JPEG or WebP image.");
  if (declaredMime && acceptedMimes.has(declaredMime) && declaredMime !== mime)
    throw new Error("That file isn't the type of image its name says.");
  const width = Number(metadata.width || 0);
  const height = Number(metadata.height || 0);
  if (!width || !height || width * height > maxPixels)
    throw new Error("That image is too large, or its size can't be read.");
  return { mime, width, height };
}

/** MP4 or WebM by the file's first bytes, else "". HEIF and AVIF images share MP4's box format. */
function sniffVideo(buffer: Buffer) {
  if (
    buffer.length > 12 &&
    buffer.toString("latin1", 4, 8) === "ftyp" &&
    !/^(hei|hev|mif|msf|avi)/.test(buffer.toString("latin1", 8, 12))
  )
    return "video/mp4";
  if (buffer.length > 4 && buffer.readUInt32BE(0) === 0x1a45dfa3) return "video/webm";
  return "";
}

/** The first bytes of a file, enough for sniffVideo. */
async function fileHead(file: string, length = 16) {
  const handle = await fs.promises.open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

const savingUploads = new Map<string, Promise<void>>();

/**
 * An uploaded image, or MP4 or WebM video, as a gallery item (uploads.ts), with the `source` it was
 * imported from, if any; an owner keeps the first copy of the bytes, or of each member of an
 * imported set. The content is
 * a `buffer`, or a temporary `file` (readMultipartUpload) that is moved into place or removed.
 */
export async function saveUpload(upload: Upload, ownerId = "") {
  try {
    return await saveUploadContent(upload, ownerId);
  } finally {
    if (upload.file) await fs.promises.rm(upload.file, { force: true });
  }
}

async function saveUploadContent(
  {
    buffer,
    file: temporary,
    name,
    mime: declaredMime = "",
    source,
    prompt,
    negative,
    model,
    settings,
    resultSet,
    createdAt,
  }: Upload,
  ownerId: string,
) {
  const size = temporary ? (await fs.promises.stat(temporary)).size : buffer?.length || 0;
  if (!size) throw new Error("That file is empty.");
  const video = sniffVideo(temporary ? await fileHead(temporary) : buffer!);
  if (video && declaredMime.startsWith("image/"))
    throw new Error("That file isn't the type of image its name says.");
  const limit = video ? maxVideoBytes : maxUploadBytes;
  if (size > limit)
    throw new Error(`${video ? "Videos" : "Images"} can be up to ${megabytes(limit)} MB.`);
  // Images are small enough to read whole; a video stays on disk.
  if (!video && temporary) buffer = await fs.promises.readFile(temporary);
  const inspected = video ? { mime: video } : await inspectImage(buffer!, declaredMime);
  const digest = crypto.createHash("sha256");
  if (buffer) digest.update(buffer);
  else for await (const chunk of fs.createReadStream(temporary!)) digest.update(chunk);
  const hash = digest.digest("hex");
  // The chat watcher and the request using that attachment can arrive together.
  const key = JSON.stringify(
    resultSet ? [ownerId, resultSet.id, resultSet.index] : [ownerId, hash],
  );
  while (savingUploads.has(key)) await savingUploads.get(key);
  let release!: () => void;
  savingUploads.set(
    key,
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  try {
    const stored = (item: GalleryMedia) => {
      const media = mediaParams(item.url);
      return Boolean(media && mediaFile(media.filename, media.subfolder));
    };
    const existing = galleryItems({ ownerId, uploaded: true, setId: resultSet?.id }).find(
      (item: GalleryMedia) =>
        (resultSet
          ? item.resultSet?.id === resultSet.id && item.resultSet?.index === resultSet.index
          : !item.resultSet && item.hash === hash) && stored(item),
    );
    if (existing) return { item: existing, asset: uploadAsset(existing), added: false };
    const id = crypto.randomUUID();
    const subfolder = mediaSubfolder(ownerId);
    const filename = `${id}.${mimeExtension(inspected.mime)}`;
    const file = mediaPath(filename, subfolder);
    if (!file) throw new Error("This upload's name cannot be stored.");
    if (buffer) await writeBytesFileAsync(file, buffer, { mode: 0o600 });
    else {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.rename(temporary!, file);
    }
    if (video) {
      const clip = await probeVideo(file);
      if (!clip) {
        await fs.promises.rm(file, { force: true });
        throw new Error("That video can't be read.");
      }
      Object.assign(inspected, {
        width: clip.width,
        height: clip.height,
        durationMs: clip.durationMs,
      });
    }
    const item = uploadedGalleryItem({
      id,
      ownerId,
      name: safeName(name),
      ...inspected,
      size,
      hash,
      createdAt: createdAt || new Date().toISOString(),
      filename,
      subfolder,
      source,
      prompt,
      negative,
      model,
      settings,
      resultSet,
    });
    addGalleryItems([item]);
    return { item, asset: uploadAsset(item), added: true };
  } finally {
    savingUploads.delete(key);
    release();
  }
}

/** An upload as a reference: a video by its first frame, as reference slots take images. */
const uploadAsset = (item: GalleryMedia) =>
  item.type === "video" ? frameAsset(item, 0) : galleryAsset(item);

/**
 * A gallery image's bytes, or a video's poster (its first frame, cut by ffmpeg and cached with the
 * grid's), for captions, suggested prompts and image search.
 */
export async function galleryStill(item: GalleryMedia) {
  if (item.type !== "video") return (await publicGalleryBuffer(item)).buffer;
  const media = mediaParams(item.url);
  if (!media) throw new Error("That video is no longer in the gallery.");
  return fs.promises.readFile(
    await getComfyVideoPoster(media.filename, media.subfolder, mediaType),
  );
}

const smallStills = new Map<
  string,
  { image: Promise<{ mime: string; data: string }>; expiry: NodeJS.Timeout }
>();
function dropSmallStill(key: string) {
  clearTimeout(smallStills.get(key)?.expiry);
  smallStills.delete(key);
}

/** A ≤512 px JPEG, shared by nearby requests for the same account's image and rendition. */
export function smallImage(item: GalleryMedia, upscaled = false) {
  const version = upscaled ? item.upscale : undefined;
  if (upscaled && (version?.status !== "done" || !version.url)) return Promise.resolve(null);
  const key = JSON.stringify([item.ownerId, galleryKey(item), item.type, version?.url]);
  const cached = smallStills.get(key);
  if (cached) return cached.image;

  const original = version
    ? publicGalleryBuffer({
        id: version.url,
        url: version.url,
        outputName: version.outputName,
      }).then(({ buffer }) => buffer)
    : galleryStill(item);
  const image = original.then(async (buffer) => {
    const jpeg = await sharp(buffer)
      .rotate()
      .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
    return { mime: "image/jpeg", data: jpeg.toString("base64") };
  });
  if (smallStills.size >= 24) dropSmallStill(smallStills.keys().next().value!);
  smallStills.set(key, { image, expiry: setTimeout(() => dropSmallStill(key), 60_000).unref() });
  void image.catch(() => {
    if (smallStills.get(key)?.image === image) dropSmallStill(key);
  });
  return image;
}

function decodeGalleryReference(id = "") {
  if (!String(id).startsWith("gallery:")) return "";
  try {
    return Buffer.from(String(id).slice(8), "base64url").toString("utf8");
  } catch {
    return "";
  }
}

/** The account's own item, in its gallery or Dream's pool (Dream animates unseen results). */
function findGalleryItemForAccount(
  id: string | undefined,
  account: AccountIdentity,
): GalleryMedia | null {
  const decoded = decodeGalleryReference(id);
  const wanted = decoded || String(id || "");
  return (
    galleryItems({ named: [wanted] }).find(
      (item: GalleryMedia) =>
        recordBelongsToAccount(item, account) &&
        (galleryKey(item) === wanted || item.id === wanted || item.url === wanted) &&
        hasGalleryMedia(item),
    ) || null
  );
}

/** The account's finished Gallery video's local file, or null. */
function ownedVideoFile(account: AccountIdentity, id: string) {
  const item = findGalleryItemForAccount(id, account);
  const media = item?.type === "video" && item.status === "done" && mediaParams(item.url);
  return (media && mediaFile(media.filename, media.subfolder)) || null;
}

/** The owned Gallery video's local file, checked before a song guide is queued or read. */
export function audioGuideSourceForAccount(account: AccountIdentity, id: string) {
  const file = ownedVideoFile(account, id);
  if (!file)
    throw new Error("Choose a finished video from your Studio Gallery for the song guide.");
  return file;
}

export async function audioGuideBytesForAccount(account: AccountIdentity, id: string) {
  return extractSoundtrack(audioGuideSourceForAccount(account, id));
}

// H3 reads a reference clip at most 256 pixels a side, so a larger file only slows the request.
const maxClipBytes = 64 * 1024 * 1024;

/**
 * A video or audio slot's reference as Radiance takes it: an owned finished Gallery video, as the
 * clip with its sound when it has any (`video`), or as its sound alone (`audio`).
 */
export async function clipReferenceForAccount(account: AccountIdentity, id: string, kind: string) {
  const file = ownedVideoFile(account, id);
  if (!file) throw new Error("That reference video is no longer in the gallery.");
  if (kind === "audio") return { bytes: await extractSoundtrack(file) };
  if ((await fs.promises.stat(file)).size > maxClipBytes)
    throw new Error(`Reference videos can be up to ${megabytes(maxClipBytes)} MB.`);
  const clip = await probeVideo(file);
  if (!clip) throw new Error("That reference video can't be read.");
  return {
    bytes: await fs.promises.readFile(file),
    sound: clip.audio ? await extractSoundtrack(file) : null,
  };
}

export async function publicGalleryBuffer(item: GalleryMedia) {
  const imported = importedImageFile(item);
  if (imported && fs.existsSync(imported))
    return { buffer: fs.readFileSync(imported), mime: "image/png", name: item.outputName };
  const media = mediaParams(item.url);
  if (media) {
    const file = mediaFile(media.filename, media.subfolder);
    if (!file)
      throw Object.assign(new Error("That image is no longer in the gallery."), { status: 404 });
    return {
      buffer: fs.readFileSync(file),
      mime: mimeFromName(file),
      name: item.outputName || path.basename(file),
    };
  }
  if (!String(item.url || "").startsWith("/comfy/view?"))
    throw new Error("That image is no longer in the gallery.");
  const data = await comfyFile(item.url);
  return {
    buffer: Buffer.from(data),
    mime: mimeFromName(item.outputName || item.filename || item.url),
    name: item.outputName || item.filename || "generated-image.png",
  };
}

// Marks a reference to a frame of a finished video (its last, or at a time in milliseconds), which is
// cut from the video when a run is staged.
const framePattern = /^(.*):(?:last-frame|frame-(\d+))$/;
const frameSuffix = (at: FrameTime) => (at === "last" ? ":last-frame" : `:frame-${at}`);

/** A frame reference's video id and time ("last" or milliseconds), or null for any other id. */
function frameReference(id: string): { videoId: string; at: FrameTime } | null {
  const match = framePattern.exec(String(id));
  return match && { videoId: match[1], at: match[2] === undefined ? "last" : Number(match[2]) };
}

/**
 * A finished video of this request's own, as the reference for one of its frames.
 * Nothing is stored: the id carries the video's own reference and the frame
 * is cut when used.
 */
function frameAssetForAccount(
  account: AccountIdentity,
  galleryItemId: string | undefined,
  at: FrameTime,
) {
  const item = findGalleryItemForAccount(galleryItemId, account);
  if (!item || item.type !== "video" || item.status !== "done" || !item.url)
    throw new Error("That video is no longer in the gallery.");
  return frameAsset(item, at);
}

function frameAsset(item: GalleryMedia, at: FrameTime) {
  const asset = galleryAsset(item);
  const label = at === "last" ? "last frame" : `frame at ${(at / 1000).toFixed(1)} s`;
  return {
    ...asset,
    id: `${asset.id}${frameSuffix(at)}`,
    name: `${String(asset.name).replace(/\.[a-z0-9]+$/i, "")} ${label}.png`,
    mime: "image/png",
    size: 0,
    url: "",
    thumbnailUrl: item.thumbnailUrl || "",
  };
}

async function frameBytes(
  account: AccountIdentity,
  { videoId, at }: { videoId: string; at: FrameTime },
) {
  const item = findGalleryItemForAccount(videoId, account);
  if (!item || item.type !== "video" || item.status !== "done")
    throw new Error("That video is no longer in the gallery.");
  const video = {
    buffer: (await publicGalleryBuffer(item)).buffer,
    name: item.outputName || item.filename || "video",
  };
  return {
    buffer: await extractFrame(video.buffer, at),
    mime: "image/png",
    name: `${String(video.name).replace(/\.[a-z0-9]+$/i, "")}-${at === "last" ? "last-frame" : `frame-${at}`}.png`,
  };
}

/**
 * The local file (null once the owner's video is gone) and time of a video frame reference (an
 * Extend's start), or null for any other reference.
 */
export function frameSourceFile(id: string, ownerId = "") {
  const frame = frameReference(id);
  if (!frame) return null;
  const item = findGalleryItemForAccount(frame.videoId, { userId: ownerId });
  const media = item?.type === "video" && mediaParams(item.url);
  return { file: (media && mediaFile(media.filename, media.subfolder)) || null, at: frame.at };
}

/**
 * `frame` picks a video's frame: "last", or a time in milliseconds. `clip` takes a whole video, as
 * a video or audio slot does.
 */
export function referenceAssetForAccount(
  account: AccountIdentity,
  galleryItemId: string,
  { frame = "", clip = false }: { frame?: FrameTime | ""; clip?: boolean } = {},
) {
  if (frame !== "") return frameAssetForAccount(account, galleryItemId, frame);
  const publicItem = findGalleryItemForAccount(galleryItemId, account);
  if (
    publicItem &&
    publicItem.type === (clip ? "video" : "image") &&
    publicItem.status === "done" &&
    publicItem.url
  )
    return galleryAsset(publicItem);
  throw new Error(`That ${clip ? "video" : "image"} is no longer in the gallery.`);
}

/** Reopen one saved reference without enumerating the catalogue or reading worker media. */
export function referenceAssetMetadataForAccount(account: AccountIdentity, id: string) {
  const frame = frameReference(id);
  const item = findGalleryItemForAccount(frame ? frame.videoId : id, account);
  // A plain video is a video or audio slot's clip.
  if (
    !item ||
    item.status !== "done" ||
    !item.url ||
    (frame ? item.type !== "video" : !["image", "video"].includes(item.type ?? ""))
  )
    throw new Error("That reference is gone.");
  const asset = frame ? frameAssetForAccount(account, item.id, frame.at) : galleryAsset(item);
  return { ...asset, id };
}

/**
 * An image shown upscaled is used upscaled: its sharper pixels, scaled back to
 * the original's size, since an image-to-image start image is encoded at its
 * own size and a 4x one would make a 4x render (slow, and often out of GPU
 * memory). Decided when a run is staged, so switching the upscale off in the
 * viewer goes back to the original for the next run. When anything about the
 * upscale is off, the original is used.
 */
async function preferUpscale(original: ImageBytes, readUpscale: () => Promise<ImageBytes>) {
  try {
    const upscaled = await readUpscale();
    if (!upscaled) return original;
    const { width, height } = await sharp(original.buffer, {
      limitInputPixels: maxPixels,
    }).metadata();
    if (!width || !height) return original;
    const buffer = await sharp(upscaled.buffer, { limitInputPixels: maxPixels })
      .resize({ width, height, fit: "fill", kernel: "lanczos3" })
      .png()
      .toBuffer();
    return {
      buffer,
      mime: "image/png",
      name: String(original.name || "reference").replace(/\.[a-z0-9]+$/i, "") + ".png",
    };
  } catch {
    return original;
  }
}

/**
 * Ownership can be checked while a selected worker is offline, without fetching its media. A
 * video or audio slot (`kind`) takes a whole video; a picture slot an image or a video's frame.
 */
export function referenceExistsForAccount(account: AccountIdentity, id: string, kind = "image") {
  const frame = kind === "image" && frameReference(id);
  const item = findGalleryItemForAccount(frame ? frame.videoId : id, account);
  return Boolean(
    item &&
    item.status === "done" &&
    item.url &&
    item.type === (frame || kind !== "image" ? "video" : "image"),
  );
}

/**
 * An image reference's gallery caption (domain/captions.ts), or "" for a video frame, whose caption
 * describes the video's first frame rather than this one.
 */
export function captionForReferenceAccount(account: AccountIdentity, id: string) {
  if (frameReference(id)) return "";
  const caption = findGalleryItemForAccount(id, account)?.caption?.text;
  return typeof caption === "string" ? caption.trim() : "";
}

/** The bytes a run gets for a reference. */
export async function bytesForReferenceAccount(account: AccountIdentity, id: string) {
  const frame = frameReference(id);
  if (frame) return frameBytes(account, frame);
  const item = findGalleryItemForAccount(id, account);
  if (!item || item.type !== "image" || item.status !== "done")
    throw new Error("That image is no longer in the gallery.");
  return referenceImageBytes(item);
}

export async function referenceImageBytes(item: GalleryMedia, { usePreviousUpscale = false } = {}) {
  const original = await publicGalleryBuffer(item);
  if (
    !item.upscaleActive ||
    !item.upscale?.url ||
    (!usePreviousUpscale && item.upscale.status !== "done")
  )
    return original;
  const { url, outputName } = item.upscale;
  return preferUpscale(original, () =>
    publicGalleryBuffer({ id: url, url, outputName, type: "image" }),
  );
}

/** Stages an input image on `worker`'s ComfyUI. */
export async function uploadBufferToComfy(
  worker: Worker,
  { buffer, mime, name }: ImageBytes,
  { unique = false } = {},
) {
  await inspectImage(buffer, mime);
  // Content-named files are shared between runs; a run-only copy gets its own name,
  // so removing it afterwards can never pull an input out from under another job.
  const filename = unique
    ? `studio-${crypto.randomUUID()}.${mimeExtension(mime)}`
    : referenceInputName(buffer, mime);
  const form = new FormData();
  form.append("image", new Blob([buffer as Buffer<ArrayBuffer>], { type: mime }), filename);
  form.append("type", "input");
  form.append("overwrite", "false");
  const uploaded = await comfy<{ name?: string }>(worker, "/upload/image", {
    method: "POST",
    body: form,
  });
  return { comfyName: uploaded.name || filename, name: safeName(name), mime };
}

/** A reference's image as a run takes it: sized for `generation` unless it keeps its original. */
export async function preparedReference(
  account: AccountIdentity,
  assetId: string,
  generation: ReferenceGeneration | null,
  { keepOriginal = false } = {},
) {
  const family = generation?.family ? families[generation.family] : undefined;
  const pixels =
    generation && generation.autoResizeInputs !== false && !keepOriginal
      ? Number(generation.width) * Number(generation.height)
      : 0;
  const step = family?.img2img && !family.references ? family.sizeStep || 8 : 1;
  const original = await bytesForReferenceAccount(account, assetId);
  const inspected = await inspectImage(original.buffer, original.mime);
  return prepareInputImage({ ...original, ...inspected }, { pixels, step });
}

/** Stages an account's references on `worker` for a run. */
export async function stageReferenceAssetsForAccount(
  worker: Worker,
  account: AccountIdentity,
  references: { assetId?: string; slot?: string; source?: string; strength?: number }[] = [],
  {
    unique = false,
    generation = null,
  }: { unique?: boolean; generation?: ReferenceGeneration | null } = {},
) {
  const staged = [];
  for (const reference of Array.isArray(references) ? references : []) {
    const assetId = String(reference?.assetId || "");
    const slot = String(reference?.slot || "reference");
    if (!assetId) continue;
    // Inpaint stitches the crop back onto the full original. Its existing crop pipeline
    // already limits sampling pixels and keeps the painted mask aligned.
    const bytes = await preparedReference(account, assetId, generation, {
      keepOriginal: Boolean(generation?.inpaint) && staged.length === 0,
    });
    // Content names are reused, so a resized file is not uploaded again on every run; a unique
    // copy is the run's own and goes when it ends (media-store.ts temporaryInputFiles).
    const uploaded = await uploadBufferToComfy(worker, bytes, { unique });
    staged.push({
      slot,
      assetId,
      source: String(reference?.source || ""),
      ...(Number.isFinite(reference?.strength) ? { strength: reference.strength } : {}),
      ...uploaded,
      ...(unique ? { temporary: true } : {}),
      ...(bytes.width ? { width: bytes.width, height: bytes.height } : {}),
    });
  }
  return staged;
}
