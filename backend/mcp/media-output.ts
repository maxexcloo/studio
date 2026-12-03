import sharp from "sharp";

import type { MediaItem } from "../../frontend/src/types.ts";
import { frameSize } from "../domain/animate-profile.ts";
import { imageMimes } from "../domain/reference-names.ts";
import type { ModelProfile } from "../model/models.ts";
import type { McpMedia } from "./media.ts";

type ResultOutput = { url: string; galleryItemId?: string };
type BufferedMedia = { content: Buffer; mime: string; file?: never };
type DeliveredMedia = BufferedMedia | { file: string; mime: string; content?: never };
type ReadOptions = NonNullable<Parameters<McpMedia["job"]>[3]>;

const previewSize = 1024;
const sheetWidth = 1024;
const sheetGap = 8;
const sheetGround = "#18181b";

export const finished = new Set(["done", "completed", "succeeded"]);

export function mcpOutputPath(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return false;
  try {
    const url = new URL(value, "http://localhost");
    // ComfyUI outputs, or Studio-owned media (media-paths.ts), which the studio serves itself.
    return (
      url.origin === "http://localhost" &&
      url.pathname === "/comfy/view" &&
      Boolean(url.searchParams.get("filename")) &&
      (!url.searchParams.has("type") ||
        ["output", "media"].includes(url.searchParams.get("type") ?? ""))
    );
  } catch {
    return false;
  }
}

export function available(
  job: { status: string; outputs?: Partial<ResultOutput>[] },
  index: number,
): ResultOutput {
  // An unfinished job has no output to choose yet; saying so keeps a chat from retrying at a finished job.
  if (!finished.has(job.status))
    throw new Error(
      `This result is still ${job.status || "running"}. Share its link and try again when it finishes.`,
    );
  const output = job.outputs?.[index];
  if (!Number.isInteger(index) || index < 0 || !mcpOutputPath(output?.url))
    throw new Error("Choose an available output from this completed job.");
  return output as ResultOutput;
}
export async function download(
  this: McpMedia,
  owner: string,
  jobId: string,
  index: number,
  options: ReadOptions = {},
): Promise<BufferedMedia> {
  const job = await this.job(owner, jobId, 0, options);
  const output = this.available(job, index);
  return this.readOutput(output, owner);
}

export async function signedResult(
  this: McpMedia,
  owner: string,
  jobId: string,
  index: number,
): Promise<DeliveredMedia> {
  if (!this.resolveSignedResult) throw new Error("The signed result is unavailable.");
  const result: DeliveredMedia | null = await this.resolveSignedResult(owner, jobId, index);
  if (!(result?.content || result?.file) || !result.mime)
    throw new Error("The signed result is unavailable.");
  return result;
}
/** A gallery item's finished media, read as its owner (`credential`) and rechecked here. */
export async function itemMedia(
  this: McpMedia,
  owner: string,
  id: string,
  credential?: ReadOptions["credential"],
): Promise<BufferedMedia> {
  const { item }: { item?: MediaItem } = await this.request(
    "GET",
    `/api/gallery/items/${encodeURIComponent(id)}`,
    undefined,
    owner,
    { credential },
  );
  if (
    item?.status !== "done" ||
    !mcpOutputPath(item.url) ||
    (item.dream && item.dream.state !== "kept")
  )
    throw new Error("Result not found.");
  return this.readOutput(item, owner, { credential });
}
/** A chat-sized JPEG of an image output; other media pass through unchanged. */
export async function previewOf(result: DeliveredMedia): Promise<DeliveredMedia> {
  if (!imageMimes.includes(result.mime)) return result;
  const content = await sharp(result.content ?? result.file, { limitInputPixels: 80000000 })
    .rotate()
    .resize({ width: previewSize, height: previewSize, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#fff" })
    .jpeg({ quality: 85 })
    .toBuffer();
  return { content, mime: "image/jpeg" };
}
/**
 * A run's contact sheet: its still-available images in order, in a near-square grid of equal cells
 * shaped like the first. `read(jobId, index)` returns one original; outputs deleted since are left out.
 */
export async function sheet(
  items: readonly (readonly [jobId: string, index: number])[],
  read: (jobId: string, index: number) => Promise<DeliveredMedia>,
): Promise<BufferedMedia> {
  const images = (await Promise.allSettled(items.map(([jobId, index]) => read(jobId, index))))
    .filter((item) => item.status === "fulfilled")
    .map((item) => item.value)
    .filter((item) => imageMimes.includes(item.mime));
  if (!images.length) throw new Error("The sheet's images are unavailable.");
  const open = (image: DeliveredMedia) =>
    sharp(image.content ?? image.file, { limitInputPixels: 80000000 }).rotate();
  const { info } = await open(images[0]).toBuffer({ resolveWithObject: true });
  const columns = Math.ceil(Math.sqrt(images.length));
  const rows = Math.ceil(images.length / columns);
  const width = Math.floor((sheetWidth - sheetGap * (columns - 1)) / columns);
  const height = Math.round(width * Math.min(2, Math.max(0.5, info.height / info.width)));
  const tiles = await Promise.all(
    images.map((image) =>
      open(image)
        .resize({ width, height, fit: "contain", background: sheetGround })
        .flatten({ background: sheetGround })
        .toBuffer(),
    ),
  );
  const content = await sharp({
    create: {
      width: columns * width + sheetGap * (columns - 1),
      height: rows * height + sheetGap * (rows - 1),
      channels: 3,
      background: sheetGround,
    },
  })
    .composite(
      tiles.map((input, position) => ({
        input,
        left: (position % columns) * (width + sheetGap),
        top: Math.floor(position / columns) * (height + sheetGap),
      })),
    )
    .jpeg({ quality: 85 })
    .toBuffer();
  return { content, mime: "image/jpeg" };
}
export async function readOutput(
  this: McpMedia,
  output: Pick<ResultOutput, "url">,
  owner = "",
  options: ReadOptions = {},
): Promise<BufferedMedia> {
  const { content, mime } = await this.callMedia("GET", output.url, undefined, owner, options);
  if (content.length > 128000000) throw new Error("Download large results directly from Studio.");
  return { content, mime };
}
/** The size a profile framed by its reference draws for reference `id`: its proportions at the profile's pixel count. */
export async function referenceFrame(
  this: McpMedia,
  owner: string,
  profile: ModelProfile,
  id: string,
) {
  const { content } = await this.callMedia(
    "GET",
    `/api/reference-assets/${encodeURIComponent(id)}/media`,
    undefined,
    owner,
  );
  const { width, height } = await sharp(content, { limitInputPixels: 80000000 }).metadata();
  if (width === undefined || height === undefined || width <= 0 || height <= 0) return {};
  return frameSize(profile, width, height) || {};
}
