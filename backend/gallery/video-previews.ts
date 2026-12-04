import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { Request, Response } from "express";

import { comfyFileUrl, localOutputFile } from "../comfy/comfy.ts";
import { sendMediaBuffer } from "../comfy/media-response.ts";
import { digest } from "../domain/values.ts";
import { dataDir } from "../persistence/data-dir.ts";
import { mediaType } from "../persistence/media-paths.ts";
import { logWarning } from "../runtime/crash-log.ts";

const encoder = "ffmpeg";
const dir = path.join(dataDir, ".video-previews");
// Grid tiles run up to ~700 CSS px on a 2x screen: 720 keeps them sharp at a few MB per clip.
const version = "v2-720-24-8";
const previewEdge = 720;
const posterEdge = 768;
const maxSourceBytes = 512 * 1024 * 1024;
export const maxCacheBytes = 512 * 1024 * 1024;
type Revision = Pick<fs.Stats, "size" | "mtimeMs">;
type Lane = "audio" | "play" | "poster" | "preview";
type Work = () => Promise<void>;
type Encoding = { code: number | null; stdout: Buffer; stderr: string; timedOut: boolean };
type EncodingOptions = { timeout?: number; limit?: number; stdin?: Buffer; low?: boolean };
type VideoProbe = NonNullable<Awaited<ReturnType<typeof probeVideo>>>;
type FrameTime = number | "last";

const pending = new Map<string, Promise<unknown>>();
const remoteVersions = new Map<
  string,
  { file: string; checked: number; etag: string | null; modified: string | null }
>();
let lastSweep = 0;

/**
 * One encoder at a time in each lane, so a still (a fraction of a second, and what a paused or
 * waiting tile shows) never waits for a grid preview or a viewer's playback copy. Nothing is turned
 * away; a grid of hundreds of imported videos simply works down the list.
 */
const lanes: Record<Lane, Work[]> = { audio: [], play: [], poster: [], preview: [] };
const running = new Set<Lane>();
function queued<T>(work: () => Promise<T>, { lane = "preview" }: { lane?: Lane } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    lanes[lane].push(async () => {
      try {
        resolve(await work());
      } catch (error) {
        reject(error);
      }
    });
    void drain(lane);
  });
}
async function drain(lane: Lane) {
  if (running.has(lane)) return;
  running.add(lane);
  while (lanes[lane].length) await lanes[lane].shift()!();
  running.delete(lane);
}

/** Nothing encoding or waiting to: background work (media-warmup.ts) goes only then. */
export function encoderIdle() {
  return !running.size && Object.values(lanes).every((jobs) => !jobs.length);
}

/** Only one low-priority, single-threaded child encodes at a time. */
async function encode(input: string, output = "pipe:1") {
  const { code, stdout, stderr, timedOut } = await run(
    [
      "-loglevel",
      "error",
      "-y",
      "-threads",
      "1",
      "-i",
      input,
      "-t",
      "8",
      "-map",
      "0:v:0",
      "-an",
      "-sn",
      "-dn",
      "-filter_threads",
      "1",
      "-vf",
      `fps=24,scale=w='min(${previewEdge},iw)':h='min(${previewEdge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`,
      "-c:v",
      "libx264",
      "-threads",
      "1",
      "-preset",
      "veryfast",
      "-crf",
      "26",
      "-pix_fmt",
      "yuv420p",
      "-map_metadata",
      "-1",
      "-movflags",
      output === "pipe:1" ? "frag_keyframe+empty_moov+default_base_moof" : "+faststart",
      "-f",
      "mp4",
      output,
    ],
    { timeout: 180_000, limit: 32 * 1024 * 1024, low: true },
  );
  if (code !== 0 || timedOut)
    throw new Error(
      timedOut
        ? "Preview encoding timed out."
        : `Preview encoding failed: ${stderr.slice(0, 2000) || code}`,
    );
  return output === "pipe:1" ? stdout : output;
}

async function sweep() {
  if (Date.now() - lastSweep < 60_000) return;
  lastSweep = Date.now();
  const names = await fs.promises.readdir(dir);
  const entries = (
    await Promise.all(
      names
        // Stills stay: they are small, and a tile shows nothing without one.
        .filter((n) => n.endsWith(".mp4"))
        .map(async (name) => {
          const file = path.join(dir, name);
          const stat = await fs.promises.stat(file);
          return { file, size: stat.size, used: stat.atimeMs };
        }),
    )
  ).sort((a, b) => a.used - b.used);
  let size = entries.reduce((n, e) => n + e.size, 0);
  if (size <= maxCacheBytes) return;
  for (const entry of entries) {
    if (size <= maxCacheBytes * 0.8 || Date.now() - entry.used < 15 * 60_000) break;
    await fs.promises.rm(entry.file, { force: true });
    size -= entry.size;
  }
}

function coalesce<T>(
  key: string,
  work: () => Promise<T>,
  { lane = "preview" }: { lane?: Lane | null } = {},
): Promise<T> {
  const existing = pending.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const result = (lane ? queued(work, { lane }) : work()).finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}

function identityKey(identity: string) {
  return digest(`${version}:${identity}`);
}
/** What a video's cached copies are filed under: its file, and the worker holding a ComfyUI one. */
function sourceIdentity(filename: string, subfolder: string, type: string, worker = "") {
  return `/view?${new URLSearchParams({ filename, subfolder, type, ...(worker ? { worker } : {}) })}`;
}

const previewFile = (identity: string, stat: Revision) =>
  path.join(dir, `${identityKey(identity)}-${digest(`${stat.size}:${stat.mtimeMs}`)}.mp4`);

export async function getFileVideoPreview(file: string, identity = file) {
  const stat = await fs.promises.stat(file);
  if (stat.size > maxSourceBytes) throw new Error("This video is too large for a grid preview.");
  const key = identityKey(identity);
  const output = previewFile(identity, stat);
  if (fs.existsSync(output)) return output;
  return coalesce(key, async () => {
    await fs.promises.mkdir(dir, { recursive: true });
    const temporary = `${output}.${crypto.randomUUID()}.part`;
    try {
      await encode(file, temporary);
      await fs.promises.rename(temporary, output);
      await sweep().catch(() => {});
      return output;
    } finally {
      await fs.promises.rm(temporary, { force: true });
    }
  });
}

/**
 * Runs ffmpeg and gives back its exit code, stdout and stderr. `stdin` feeds it bytes; `low` runs
 * it at low priority; past `timeout` or `limit` bytes of output it is killed.
 */
function run(
  args: string[],
  { timeout = 20_000, limit = 4 * 1024 * 1024, stdin, low = false }: EncodingOptions = {},
): Promise<Encoding> {
  return new Promise((resolve, reject) => {
    const child = spawn(encoder, ["-hide_banner", "-nostdin", ...args], {
      stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    if (low)
      try {
        os.setPriority(child.pid!, os.constants.priority.PRIORITY_LOW);
      } catch {
        /* Not all platforms permit nice. */
      }
    const chunks: Buffer[] = [];
    let length = 0;
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeout);
    child.stdout!.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length > limit) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      if (stderr.length < 16_000) stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(chunks), stderr, timedOut });
    });
    if (stdin) {
      child.stdin!.on("error", () => {});
      child.stdin!.end(stdin);
    }
  });
}

export async function muxMp4Audio(video: string, audio: string, output: string) {
  const { code } = await run(
    [
      "-loglevel",
      "error",
      "-xerror",
      "-y",
      "-protocol_whitelist",
      "file",
      "-f",
      "mov",
      "-i",
      video,
      "-protocol_whitelist",
      "file",
      "-f",
      "mov",
      "-i",
      audio,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c",
      "copy",
      "-map_metadata",
      "-1",
      "-movflags",
      "+faststart",
      "-f",
      "mp4",
      output,
    ],
    { low: true },
  );
  if (code !== 0) throw new Error("The Reddit video's picture and sound could not be combined.");
}

/**
 * A video's picture size (turned the way it plays, so a phone clip shot
 * upright comes out tall) and length, read from the file by ffmpeg. Null
 * when it can't be read. Imported videos have nothing else to go by.
 */
export async function probeVideo(file: string) {
  try {
    const { stderr } = await run(["-i", file], { timeout: 15_000 });
    const size = stderr.match(/Stream #[^\n]*Video:[^\n]*?[\s,](\d{2,5})x(\d{2,5})[\s,[]/);
    if (!size) return null;
    let width = Number(size[1]);
    let height = Number(size[2]);
    const rotation = stderr.match(/rotation of (-?\d+(?:\.\d+)?) degrees|rotate\s*:\s*(-?\d+)/);
    if (rotation && Math.abs(Math.round(Number(rotation[1] ?? rotation[2]) / 90)) % 2 === 1)
      [width, height] = [height, width];
    const time = stderr.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
    const durationMs = time
      ? Math.round(((Number(time[1]) * 60 + Number(time[2])) * 60 + Number(time[3])) * 1000)
      : 0;
    const fps = Number(stderr.match(/Video:[^\n]*?(\d+(?:\.\d+)?) fps/)?.[1] || 0);
    const audio = /Stream #[^\n]*Audio:/.test(stderr);
    return width > 0 && height > 0 ? { width, height, durationMs, fps, audio } : null;
  } catch {
    return null;
  }
}

/**
 * An extension joined onto the clip it continues: `source` up to `at` milliseconds (all of it for
 * "last"), then `extension` without its first frame, which repeats the frame it started from, at
 * the source's size and frame rate. Sound is kept only when both have it. Written to `output`.
 */
export async function joinClips(
  source: string,
  extension: string,
  output: string,
  at: FrameTime = "last",
  totalSeconds?: number,
) {
  const [first, second] = await Promise.all([probeVideo(source), probeVideo(extension)]);
  if (!first || !second) throw new Error("A clip to join couldn't be read.");
  if (totalSeconds && first.durationMs >= totalSeconds * 1000)
    throw new Error("The source video already reached its target length.");
  const fps = first.fps || second.fps || 24;
  const maximum = totalSeconds && Math.floor(totalSeconds * fps) / fps;
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  const [width, height] = [even(first.width), even(first.height)];
  // An extension at another aspect is fitted inside the source's frame, never stretched.
  const fit = `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`;
  const until = at === "last" ? "" : `trim=end=${(Number(at) / 1000).toFixed(3)},`;
  const skip = (1 / (second.fps || fps)).toFixed(4);
  const audio = first.audio && second.audio;
  const graph = [
    `[0:v]${until}setpts=PTS-STARTPTS,${fit}[v0]`,
    `[1:v]trim=start_frame=1,setpts=PTS-STARTPTS,${fit}[v1]`,
    ...(audio
      ? [
          `[0:a]${until.replace("trim", "atrim")}asetpts=PTS-STARTPTS[a0]`,
          `[1:a]atrim=start=${skip},asetpts=PTS-STARTPTS[a1]`,
          "[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]",
        ]
      : ["[v0][v1]concat=n=2:v=1:a=0[v]"]),
  ].join(";");
  const { code, stderr, timedOut } = await queued(() =>
    run(
      [
        "-loglevel",
        "error",
        "-y",
        "-i",
        source,
        "-i",
        extension,
        "-filter_complex",
        graph,
        "-map",
        "[v]",
        ...(audio ? ["-map", "[a]", "-c:a", "aac"] : ["-an"]),
        "-c:v",
        "libx264",
        "-threads",
        "2",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-movflags",
        "+faststart",
        ...(maximum ? ["-t", String(maximum)] : []),
        output,
      ],
      { timeout: 600_000, low: true },
    ),
  );
  if (code !== 0 || timedOut)
    throw new Error(
      timedOut ? "Joining the clips timed out." : `Joining failed: ${stderr.slice(0, 500)}`,
    );
  return output;
}

/** Reversing holds every frame in memory, so it takes clips up to this long. */
const maxReversedMs = 30_000;
const reversible = (clip: VideoProbe) => {
  if (clip.durationMs > maxReversedMs)
    throw new Error(`Only clips up to ${maxReversedMs / 1000} seconds can be reversed.`);
};
/**
 * A clip played forward then back, so it loops without a jump. The reversed half skips its first
 * frame, which is the forward half's last.
 */
const backAndForth =
  "split[a][b];[b]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[r];[a][r]concat=n=2:v=1:a=0";
/** Motion-interpolated frames to `fps` (ffmpeg's own, no ComfyUI node), estimated per block. */
const interpolated = (fps: number) => `minterpolate=fps=${fps}:mi_mode=mci`;
/**
 * The Edit menu's video edits, each the filters for the picture and for the sound (null drops it):
 * `reverse` plays it backwards; `loop` forward then back, without sound;
 * `smooth` doubles its frame rate (up to 60) with in-between frames; `slow` plays it at half speed,
 * the missing frames filled in the same way.
 */
const videoEdits: Record<string, (clip: VideoProbe) => { video: string; audio: string | null }> = {
  reverse: (clip) => {
    reversible(clip);
    return { video: "reverse", audio: "areverse" };
  },
  loop: (clip) => {
    reversible(clip);
    return { video: backAndForth, audio: null };
  },
  smooth: (clip) => {
    const fps = Math.min(60, (clip.fps || 24) * 2);
    if (fps <= clip.fps) throw new Error("This clip already plays at 60 FPS or more.");
    return { video: interpolated(fps), audio: "anull" };
  },
  slow: (clip) => ({
    video: `setpts=2*PTS,${interpolated(clip.fps || 24)}`,
    audio: "atempo=0.5",
  }),
};
export const videoEditKinds = Object.keys(videoEdits);

/** A video edit (`videoEdits` `kind`) of `source` written to `output`, keeping its sound where the edit allows. */
export async function editClip(source: string, output: string, kind: string) {
  const clip = await probeVideo(source);
  if (!clip) throw new Error("The video couldn't be read.");
  const { video, audio } = videoEdits[kind](clip);
  const sound = clip.audio && audio;
  const graph = [`[0:v]${video},format=yuv420p[v]`, ...(sound ? [`[0:a]${audio}[a]`] : [])];
  const { code, stderr, timedOut } = await queued(() =>
    run(
      [
        "-loglevel",
        "error",
        "-y",
        "-i",
        source,
        "-filter_complex",
        graph.join(";"),
        "-map",
        "[v]",
        ...(sound ? ["-map", "[a]", "-c:a", "aac"] : ["-an"]),
        "-c:v",
        "libx264",
        "-threads",
        "2",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-movflags",
        "+faststart",
        output,
      ],
      { timeout: 600_000, low: true },
    ),
  );
  if (code !== 0 || timedOut) {
    // ffmpeg's report names server paths, so it goes to the log, not the person.
    if (!timedOut) logWarning(`A video edit failed: ${stderr.slice(0, 500)}`);
    throw new Error(timedOut ? "Editing the video timed out." : "The video couldn't be edited.");
  }
  return output;
}

/** A Studio video as a looping GIF to share: its first 15 seconds at 12 FPS, 480 pixels wide. */
export async function getComfyVideoGif(filename: string, subfolder: string, type: string) {
  const local = localOutputFile(filename, subfolder, type);
  if (!local) throw new Error("Source video is unavailable.");
  const { code, stdout } = await queued(() =>
    run(
      [
        "-loglevel",
        "error",
        "-threads",
        "1",
        "-t",
        "15",
        "-i",
        local,
        "-an",
        "-vf",
        "fps=12,scale='min(480,iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer",
        "-loop",
        "0",
        "-f",
        "gif",
        "pipe:1",
      ],
      { timeout: 120_000, limit: 48 * 1024 * 1024, low: true },
    ),
  );
  if (code !== 0 || !stdout.length) throw new Error("The GIF couldn't be made.");
  return stdout;
}

/** The first frame of the source, as a JPEG that fits a grid tile. */
async function extractPoster(input: string) {
  const { code, stdout } = await run([
    "-loglevel",
    "error",
    "-threads",
    "1",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-frames:v",
    "1",
    "-an",
    "-vf",
    `scale=w='min(${posterEdge},iw)':h='min(${posterEdge},ih)':force_original_aspect_ratio=decrease`,
    "-q:v",
    "4",
    "-f",
    "image2pipe",
    "-vcodec",
    "mjpeg",
    "pipe:1",
  ]);
  if (code !== 0 || !stdout.length) throw new Error("Video thumbnail is unavailable.");
  return stdout;
}

/**
 * A tile's still, cut from the original rather than from its preview: it
 * comes long before the preview is encoded, and it is all a tile shows while
 * grid previews are paused. Cached beside the previews, by the same identity.
 */
export async function getFileVideoPoster(file: string, identity = file) {
  const stat = await fs.promises.stat(file);
  const key = identityKey(identity);
  const revision = digest(`${stat.size}:${stat.mtimeMs}`);
  const output = path.join(dir, `${key}-${revision}.jpg`);
  if (fs.existsSync(output)) return output;
  return coalesce(
    `poster:${key}`,
    async () => {
      await fs.promises.mkdir(dir, { recursive: true });
      const temporary = `${output}.${crypto.randomUUID()}.part`;
      try {
        await fs.promises.writeFile(temporary, await extractPoster(file));
        await fs.promises.rename(temporary, output);
        return output;
      } finally {
        await fs.promises.rm(temporary, { force: true });
      }
    },
    { lane: "poster" },
  );
}

/**
 * An output's still: from the file when it's on this computer, else read by ffmpeg straight from
 * `worker`'s ComfyUI, which fetches only what the first frame needs.
 */
export async function getComfyVideoPoster(
  filename: string,
  subfolder: string,
  type: string,
  worker = "",
) {
  const local = localOutputFile(filename, subfolder, type);
  if (local) return getFileVideoPoster(local, sourceIdentity(filename, subfolder, type));
  if (type === mediaType) throw new Error("Source video is unavailable.");
  const key = identityKey(sourceIdentity(filename, subfolder, type, worker));
  const output = path.join(dir, `${key}.jpg`);
  if (fs.existsSync(output)) return output;
  return coalesce(
    `poster:${key}`,
    async () => {
      await fs.promises.mkdir(dir, { recursive: true });
      const temporary = `${output}.${crypto.randomUUID()}.part`;
      try {
        const source = comfyFileUrl({ filename, subfolder, type, worker });
        await fs.promises.writeFile(temporary, await extractPoster(source));
        await fs.promises.rename(temporary, output);
        return output;
      } finally {
        await fs.promises.rm(temporary, { force: true });
      }
    },
    { lane: "poster" },
  );
}

/** An output's preview: from the file when it's on this computer, else from `worker`'s ComfyUI. */
export async function getComfyVideoPreview(
  filename: string,
  subfolder: string,
  type: string,
  worker = "",
) {
  const local = localOutputFile(filename, subfolder, type);
  if (local) return getFileVideoPreview(local, sourceIdentity(filename, subfolder, type));
  // Studio media is never fetched from ComfyUI.
  if (type === mediaType) throw new Error("Source video is unavailable.");
  const source = comfyFileUrl({ filename, subfolder, type, worker });
  const key = identityKey(sourceIdentity(filename, subfolder, type, worker));
  const known = remoteVersions.get(key);
  if (known && Date.now() - known.checked < 60_000 && fs.existsSync(known.file)) return known.file;
  return coalesce(key, async () => {
    await fs.promises.mkdir(dir, { recursive: true });
    const tempSource = path.join(dir, `${key}.${crypto.randomUUID()}.source`);
    const temporary = `${tempSource}.part`;
    try {
      const headers: Record<string, string> = known?.etag
        ? { "If-None-Match": known.etag }
        : known?.modified
          ? { "If-Modified-Since": known.modified }
          : {};
      const response = await fetch(source, { headers, signal: AbortSignal.timeout(60_000) });
      if (response.status === 304 && known && fs.existsSync(known.file)) {
        known.checked = Date.now();
        return known.file;
      }
      if (!response.ok || !response.body) throw new Error("Source video is unavailable.");
      if (Number(response.headers.get("content-length")) > maxSourceBytes) {
        await response.body.cancel();
        throw new Error("Video is too large for a preview.");
      }
      const hash = crypto.createHash("sha256");
      let bytes = 0;
      const limit = new Transform({
        transform(chunk, _encoding, callback) {
          bytes += chunk.length;
          hash.update(chunk);
          callback(
            bytes > maxSourceBytes ? new Error("Video is too large for a preview.") : null,
            chunk,
          );
        },
      });
      await pipeline(response.body, limit, fs.createWriteStream(tempSource, { flags: "wx" }));
      const output = path.join(dir, `${key}-${hash.digest("hex")}.mp4`);
      if (!fs.existsSync(output)) {
        await encode(tempSource, temporary);
        await fs.promises.rename(temporary, output);
      }
      remoteVersions.set(key, {
        file: output,
        checked: Date.now(),
        etag: response.headers.get("etag"),
        modified: response.headers.get("last-modified"),
      });
      if (remoteVersions.size > 1000) remoteVersions.delete(remoteVersions.keys().next().value!);
      await sweep().catch(() => {});
      return output;
    } finally {
      await Promise.all(
        [tempSource, temporary].map((file) => fs.promises.rm(file, { force: true })),
      );
    }
  });
}

/**
 * What a tile plays without waiting: its preview once encoded; until then a local original that
 * every browser plays as it is, while the preview is built behind it. Null when the tile must wait.
 */
export async function getInstantVideoPreview(filename: string, subfolder: string, type: string) {
  const local = localOutputFile(filename, subfolder, type);
  if (!local) return null;
  const stat = await fs.promises.stat(local);
  const preview = previewFile(sourceIdentity(filename, subfolder, type), stat);
  if (fs.existsSync(preview)) return { file: preview, original: false };
  const key = identityKey(sourceIdentity(filename, subfolder, type));
  if ((await playbackPlan(local, key, stat)) !== "original") return null;
  void getComfyVideoPreview(filename, subfolder, type).catch(() => {});
  return { file: local, original: true };
}

/**
 * Whether iOS Safari plays a video as it is: H.264 at 8-bit 4:2:0 in MP4 or QuickTime, within the
 * 4096 × 2304 an iPhone decodes, with AAC, MP3 or no sound. Read from ffmpeg's report of the file.
 */
function playsOnIos(report: string) {
  const container = report.match(/Input #0, ([^\n]*?), from/)?.[1] || "";
  const video = report.match(/Stream #[^\n]*?Video: ([^\n]*)/)?.[1] || "";
  const audio = report.match(/Stream #[^\n]*?Audio: (\w+)/)?.[1];
  const size = video.match(/[\s,](\d{2,5})x(\d{2,5})[\s,[]/);
  return (
    container.startsWith("mov,mp4") &&
    /^h264 \((?:Constrained Baseline|Baseline|Main|High)\)/.test(video) &&
    /, yuvj?420p[(,]/.test(video) &&
    size !== null &&
    Math.max(Number(size[1]), Number(size[2])) <= 4096 &&
    Math.min(Number(size[1]), Number(size[2])) <= 2304 &&
    (!audio || audio === "aac" || audio === "mp3")
  );
}

/** Whether an MP4's index (moov) comes before its media (mdat), so playback starts from its first bytes. */
async function indexFirst(file: string) {
  const handle = await fs.promises.open(file, "r");
  try {
    const { size } = await handle.stat();
    const header = Buffer.alloc(16);
    for (let at = 0; at + 8 <= size;) {
      await handle.read(header, 0, 16, at);
      const type = header.toString("latin1", 4, 8);
      if (type === "moov") return true;
      if (type === "mdat") return false;
      let length = header.readUInt32BE(0);
      if (length === 1) length = Number(header.readBigUInt64BE(8));
      if (length < 8) return false;
      at += length;
    }
    return false;
  } finally {
    await handle.close();
  }
}

/**
 * How the viewer plays a local video (see getComfyVideoPlayback): "original", "remux" or "encode".
 * Probed once per file revision and kept beside the copies, so a restart doesn't probe again.
 */
function playbackPlan(local: string, key: string, stat: Revision) {
  const file = path.join(dir, `${key}-${digest(`${stat.size}:${stat.mtimeMs}`)}.plan`);
  return coalesce(
    file,
    async () => {
      const known = await fs.promises.readFile(file, "utf8").catch(() => "");
      if (known) return known;
      if (stat.size > maxSourceBytes) throw new Error("This video is too large to play here.");
      const { stderr } = await run(["-i", local], { timeout: 15_000 });
      const plan = !playsOnIos(stderr)
        ? "encode"
        : (await indexFirst(local))
          ? "original"
          : "remux";
      // A probe that didn't get to read the file decides nothing for next time.
      if (/Input #0/.test(stderr)) {
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(file, plan);
      }
      return plan;
    },
    { lane: null },
  );
}

/**
 * What the viewer plays on every browser, since iOS Safari plays only some videos and plays them
 * smoothly only with the index first: the original when it already plays there; else a copy with
 * the index moved first (a quick stream copy); else an H.264 4:2:0 MP4 with AAC sound, at most
 * 1920 pixels a side. Copies are cached beside the previews; a person waits for them, so they go
 * ahead of grid work. Null for a video that isn't on this computer.
 */
export async function getComfyVideoPlayback(filename: string, subfolder: string, type: string) {
  const local = localOutputFile(filename, subfolder, type);
  if (!local) return null;
  const stat = await fs.promises.stat(local);
  const revision = digest(`${stat.size}:${stat.mtimeMs}`);
  const key = identityKey(sourceIdentity(filename, subfolder, type));
  const output = path.join(dir, `${key}-play-${revision}.mp4`);
  const plan = await playbackPlan(local, key, stat);
  if (plan === "original") return { file: local, original: true };
  if (fs.existsSync(output)) return { file: output, original: false };
  const file = await coalesce(
    `play:${key}`,
    async () => {
      await fs.promises.mkdir(dir, { recursive: true });
      const temporary = `${output}.${crypto.randomUUID()}.part`;
      try {
        const {
          code,
          stderr: report,
          timedOut,
        } = await run(
          [
            "-loglevel",
            "error",
            "-y",
            "-i",
            local,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-sn",
            "-dn",
            ...(plan === "remux"
              ? ["-c", "copy"]
              : [
                  "-vf",
                  "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
                  "-c:v",
                  "libx264",
                  "-threads",
                  "2",
                  "-preset",
                  "veryfast",
                  "-crf",
                  "20",
                  "-pix_fmt",
                  "yuv420p",
                  "-c:a",
                  "aac",
                ]),
            "-map_metadata",
            "-1",
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
            temporary,
          ],
          { timeout: 600_000, low: true },
        );
        if (code !== 0 || timedOut)
          throw new Error(
            timedOut
              ? "Preparing the video timed out."
              : `Preparing failed: ${report.slice(0, 500)}`,
          );
        await fs.promises.rename(temporary, output);
        await sweep().catch(() => {});
        return output;
      } finally {
        await fs.promises.rm(temporary, { force: true });
      }
    },
    { lane: "play" },
  );
  return { file, original: false };
}

/** Serves the bytes to ffmpeg over a seekable loopback URL, so MP4s with trailing metadata work and no plaintext file is written. */
async function withLoopback<T>(buffer: Buffer, work: (input: string) => Promise<T>): Promise<T> {
  const token = crypto.randomBytes(24).toString("hex");
  const server = http.createServer((req, res) => {
    if (req.url !== `/${token}` || (req.method !== "GET" && req.method !== "HEAD")) {
      res.writeHead(404).end();
      return;
    }
    const response = {
      setHeader: res.setHeader.bind(res),
      status(code: number) {
        res.statusCode = code;
        return res;
      },
      send(bytes: Buffer) {
        res.end(req.method === "HEAD" ? undefined : bytes);
      },
    };
    sendMediaBuffer(req, response, buffer);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    return await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${token}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * A video's first 15.6 seconds of sound, as stereo PCM at H3's sample rate: all of a song guide or
 * reference sound that H3's audio encoder reads.
 */
export async function extractSoundtrack(file: string) {
  return queued(
    async () => {
      const { code, stdout, timedOut } = await run(
        [
          "-loglevel",
          "error",
          "-abort_on",
          "empty_output",
          "-threads",
          "1",
          "-protocol_whitelist",
          "file,pipe",
          "-i",
          file,
          "-map",
          "0:a:0",
          "-map_metadata",
          "-1",
          "-t",
          "15.6",
          "-ac",
          "2",
          "-ar",
          "32000",
          "-c:a",
          "pcm_s16le",
          "-f",
          "wav",
          "pipe:1",
        ],
        { limit: 2 * 1024 * 1024, low: true },
      );
      if (timedOut) throw new Error("Reading the video's sound timed out.");
      if (code !== 0 || !stdout.length) throw new Error("Choose a video with readable sound.");
      return stdout;
    },
    { lane: "audio" },
  );
}

/**
 * A video's frame at full size, as a PNG: its last (the first frame of its extension), or the one
 * at a time in milliseconds. For the last, only the final half second is decoded, then played
 * backwards so the first frame out is the last one in.
 */
export async function extractFrame(buffer: Buffer, at: FrameTime = "last") {
  if (buffer.length > maxSourceBytes) throw new Error("This video is too large to extend.");
  // The last frame is the first of the reversed final half second.
  const seek =
    at === "last" ? ["-sseof", "-0.5"] : ["-ss", (Math.max(0, Number(at) || 0) / 1000).toFixed(3)];
  return queued(
    () =>
      withLoopback(buffer, async (input) => {
        const { code, stdout } = await run(
          [
            "-loglevel",
            "error",
            "-threads",
            "1",
            ...seek,
            "-i",
            input,
            "-map",
            "0:v:0",
            "-an",
            ...(at === "last" ? ["-vf", "reverse"] : []),
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
          ],
          { timeout: 60_000, limit: 64 * 1024 * 1024 },
        );
        if (code !== 0 || !stdout.length) throw new Error("The video's frame couldn't be read.");
        return stdout;
      }),
    { lane: "poster" },
  );
}

export function sendVideoPreview(
  _req: Request,
  res: Response,
  file: string,
  cacheControl = "private, max-age=60",
) {
  const now = new Date();
  fs.promises
    .stat(file)
    .then((stat) => fs.promises.utimes(file, now, stat.mtime))
    .catch(() => {});
  res.sendFile(file, {
    dotfiles: "allow",
    headers: {
      "Content-Type": "video/mp4",
      "Cache-Control": cacheControl,
      "Content-Disposition": "inline",
    },
  });
}

/** Extract a still from the small preview; private frames remain in memory. */
async function getVideoPoster(preview: string | Buffer) {
  const file = typeof preview === "string" ? `${preview}.jpg` : "";
  if (file && fs.existsSync(file)) return file;
  const work = async () => {
    const { code, stdout } = await run(
      [
        "-loglevel",
        "error",
        "-threads",
        "1",
        "-i",
        typeof preview === "string" ? preview : "pipe:0",
        "-frames:v",
        "1",
        "-an",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-q:v",
        "3",
        "pipe:1",
      ],
      {
        timeout: 15_000,
        limit: 2 * 1024 * 1024,
        stdin: typeof preview === "string" ? undefined : preview,
      },
    );
    if (code !== 0 || !stdout.length) throw new Error("Video thumbnail is unavailable.");
    if (file) await fs.promises.writeFile(file, stdout);
    return file || stdout;
  };
  return file
    ? coalesce(`poster:${file}`, work, { lane: "poster" })
    : queued(work, { lane: "poster" });
}

/** Sends a still: a cached file, or bytes in memory. `preview` may already be the still. */
export async function sendVideoPoster(
  _req: Request,
  res: Response,
  preview: string | Buffer,
  cacheControl = "private, max-age=60",
) {
  const poster =
    typeof preview === "string" && preview.endsWith(".jpg")
      ? preview
      : await getVideoPoster(preview);
  if (typeof poster === "string")
    res.sendFile(poster, {
      dotfiles: "allow",
      headers: { "Content-Type": "image/jpeg", "Cache-Control": cacheControl },
    });
  else res.type("image/jpeg").send(poster);
}
