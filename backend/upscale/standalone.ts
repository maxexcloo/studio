import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { setTimeout as delay } from "node:timers/promises";

import sharp from "sharp";

import { workerReachable } from "../comfy/backends.ts";
import { isTransientComfyError } from "../comfy/queue.ts";
import { probeVideo } from "../gallery/video-previews.ts";
import { writeBytesFileAsync } from "../persistence/json-store.ts";
import {
  mediaFile,
  mediaParams,
  mediaPath,
  mediaSubfolder,
  mediaUrls,
  videoPattern,
} from "../persistence/media-paths.ts";
import { referenceImageBytes } from "../reference/references.ts";
import { parkedWorkers } from "../runtime/services.ts";
import { listWorkers, pickWorker, workerById, workerTokenHeader } from "../runtime/workers.ts";
import { seedVR2Nodes } from "./seedvr2.ts";
import { vaeFile } from "./weights.ts";

const route = "/studio/worker/upscale";

type StandaloneSource = { extension: string; width: number; height: number } & (
  | { file: string; bytes?: never }
  | { file?: never; bytes: Buffer }
);
type StandalonePlan = {
  preScale?: number;
  resolution?: number;
  target?: number;
  maxResolution?: number;
  blocksToSwap?: number;
  tileSize?: number;
  model?: string;
};
type StandaloneInfo = Record<string, unknown> & { upscaleReady?: boolean };
type WorkerError = Error & {
  status?: number;
  providerFailed?: boolean;
  providerRejected?: boolean;
};

export function standaloneUpscaleWorker(engine = "seedvr2") {
  return pickWorker("upscale", {
    workers: listWorkers().filter((worker) => worker.backend === engine),
    online: workerReachable,
  });
}

export async function radianceUpscalePlacement(worker: { url: string }) {
  const response = await fetch(`${worker.url}/studio/worker/upscale-placement`, {
    headers: workerTokenHeader(),
    redirect: "error",
    signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) throw new Error("Waiting for Radiance's upscale placement to answer.");
  return (await response.json()) as { mode: "home" | "switching" | "upscaling"; models: string[] };
}

async function request(
  id: string | undefined,
  endpoint = "",
  options: Omit<RequestInit, "body"> & { body?: Buffer | fs.ReadStream; duplex?: "half" } = {},
) {
  const worker = workerById(id);
  if (!worker) throw new Error("The upscale worker is no longer configured.");
  const headers = workerTokenHeader();
  if (!headers["X-Studio-Worker-Token"])
    throw new Error("STUDIO_WORKER_TOKEN is required for the upscale worker.");
  const response = await fetch(`${worker.url}${route}${endpoint}`, {
    signal: AbortSignal.timeout(5000),
    ...(options as RequestInit),
    headers,
    redirect: "error",
  });
  if (!response.ok) {
    const message = await response.text();
    throw Object.assign(new Error(message || `Upscale worker returned HTTP ${response.status}.`), {
      status: response.status,
    });
  }
  return response;
}

export async function standaloneInfo(
  id: string,
  { parked }: { parked?: boolean } = {},
): Promise<StandaloneInfo> {
  // A stopped pod cannot report its local files. Admission checks inventory after it starts.
  if (parked) return { upscaleReady: true };
  const engine = workerById(id)?.backend;
  const inventory = (await (await request(id)).json()) as {
    engine?: string;
    ready?: boolean;
    weights: string[];
  };
  if (engine !== "seedvr2")
    return { upscaleReady: inventory.engine === engine && inventory.ready === true };
  const dit = inventory.weights.filter((name) =>
    /^seedvr2_ema_[37]b[-\w]+\.(safetensors|gguf)$/i.test(name),
  );
  const vae = dit.length > 0 ? [vaeFile] : [];
  const info = Object.fromEntries(seedVR2Nodes.map((node) => [node, {}]));
  info.SeedVR2LoadDiTModel = { input: { required: { model: [dit] } } };
  info.SeedVR2LoadVAEModel = { input: { required: { model: [vae] } } };
  return info;
}

export async function standaloneWorkerInfo(
  worker: ReturnType<typeof listWorkers>[number],
  loadComfyContext: (
    id: string,
    options?: { force?: boolean },
  ) => Promise<{ info?: StandaloneInfo }>,
  controller?: Parameters<typeof parkedWorkers>[0],
  options?: { force?: boolean },
) {
  if ((await parkedWorkers(controller, [worker])).has(worker.id))
    return standaloneInfo(worker.id, { parked: true });
  return (await loadComfyContext(worker.id, options)).info;
}

export async function standaloneSource(
  item: Parameters<typeof referenceImageBytes>[0] | null | undefined,
): Promise<StandaloneSource> {
  if (!item) throw new Error("The upscale source is no longer in your gallery.");
  if (item.type === "video") {
    const media = mediaParams(item.url);
    const file = media && mediaFile(media.filename, media.subfolder);
    const extension = file ? path.extname(file).toLowerCase() : "";
    if (!file || !videoPattern.test(extension))
      throw new Error("The original video must be stored in Studio as MP4, WebM, MOV, MKV or M4V.");
    const info = await probeVideo(file);
    if (!info?.width || !info?.height) throw new Error("The video dimensions could not be read.");
    return { file, extension, width: info.width, height: info.height };
  }
  const { buffer } = await referenceImageBytes(item, { usePreviousUpscale: true });
  const { data, info } = await sharp(buffer)
    .rotate()
    .toColourspace("srgb")
    .png()
    .toBuffer({ resolveWithObject: true });
  return { bytes: data, extension: ".png", width: info.width, height: info.height };
}

export async function submitStandalone(
  id: string,
  jobId: string,
  source: StandaloneSource,
  plan: StandalonePlan,
) {
  const { preScale, resolution, maxResolution, blocksToSwap, tileSize, model } = plan;
  const query = new URLSearchParams({
    extension: source.extension,
    preScale: String(preScale),
    resolution: String(resolution),
    target: String(plan.target || 0),
    maxResolution: String(maxResolution),
    blocksToSwap: String(model?.includes("3b") ? Math.min(Number(blocksToSwap), 32) : blocksToSwap),
    tileSize: String(tileSize),
    model: model || "",
    seed: String(crypto.randomInt(1, 2 ** 31)),
  });
  try {
    await request(id, `/${jobId}?${query}`, {
      method: "PUT",
      body: source.file ? fs.createReadStream(source.file) : source.bytes,
      duplex: "half",
      signal: AbortSignal.timeout(120_000),
    });
  } catch (failure) {
    const error = failure as WorkerError;
    if (error.status !== undefined && error.status >= 400 && error.status < 500)
      error.providerRejected = true;
    throw error;
  }
}

export async function waitForStandalone(id: string, jobId: string, stopping: () => boolean) {
  const started = Date.now();
  let lastAnswer = started;
  while (true) {
    try {
      // Stop is sent after this runner has confirmed the original PUT was accepted.
      if (stopping()) await stopStandalone(id, jobId);
      const { status, error } = (await (await request(id, `/${jobId}`)).json()) as {
        status: string;
        error?: string;
      };
      if (status === "failed" && error)
        throw Object.assign(new Error(error), { providerFailed: true });
      lastAnswer = Date.now();
      if (status !== "running") return status;
    } catch (failure) {
      const error = failure as WorkerError;
      if (error.status === 404) {
        // A restored job may first reach the worker while its original upload is arriving.
        if (Date.now() - started > 5000)
          throw Object.assign(new Error("The upscale worker lost the upscale."), {
            droppedRun: true,
          });
      } else if (!isTransientComfyError(error)) {
        error.providerFailed = true;
        throw error;
      } else if (Date.now() - lastAnswer >= 60_000)
        throw Object.assign(new Error("The upscale worker stopped answering."), {
          droppedRun: true,
        });
    }
    await delay(1600);
  }
}

export async function saveStandalone(id: string, jobId: string, kind: string, ownerId: string) {
  const video = kind === "video";
  const response = await request(id, `/${jobId}?result=1`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.body) throw new Error("The upscale worker returned no result data.");
  const subfolder = mediaSubfolder(ownerId);
  const filename = `upscale-${jobId}.${video ? "mp4" : "png"}`;
  const file = mediaPath(filename, subfolder);
  if (!file) throw new Error("The upscale result's name cannot be stored.");
  let dimensions: { width: number; height: number } | undefined;
  await writeBytesFileAsync(file, Readable.fromWeb(response.body as ReadableStream), {
    mode: 0o600,
    async validate(temporary) {
      const measured = video
        ? await probeVideo(temporary)
        : await sharp(temporary)
            .metadata()
            .catch(() => null);
      if (!measured?.width || !measured?.height)
        throw Object.assign(new Error("The upscale worker saved an unreadable result."), {
          providerFailed: true,
        });
      dimensions = { width: measured.width, height: measured.height };
    },
  });
  return {
    filename,
    ...mediaUrls(filename, subfolder),
    type: kind,
    width: dimensions!.width,
    height: dimensions!.height,
  };
}

export async function stopStandalone(id: string | undefined, jobId: string, discard = false) {
  await request(id, `/${jobId}${discard ? "?discard=1" : ""}`, { method: "DELETE" });
}
