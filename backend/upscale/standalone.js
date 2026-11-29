import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import sharp from "sharp";

import { workerReachable } from "../comfy/backends.js";
import { isTransientComfyError } from "../comfy/queue.js";
import { writeBytesFileAsync } from "../json-store.js";
import { mediaFile, mediaParams, mediaPath, mediaSubfolder, mediaUrls } from "../media-paths.js";
import { nodePacks } from "../node-packs.js";
import { referenceImageBytes } from "../references.js";
import { parkedWorkers } from "../runtime/services.ts";
import { probeVideo } from "../video-previews.js";
import { listWorkers, pickWorker, workerById, workerTokenHeader } from "../workers.js";

const route = "/studio/worker/upscale";
const vaeFile = "ema_vae_fp16.safetensors";
const videoExtensions = [".mp4", ".webm", ".mov", ".mkv", ".m4v"];

export function standaloneUpscaleWorker(engine = "seedvr2") {
  return pickWorker("upscale", {
    workers: listWorkers().filter((worker) => worker.backend === engine),
    online: workerReachable,
  });
}

async function request(id, endpoint = "", options = {}) {
  const worker = workerById(id);
  if (!worker) throw new Error("The upscale worker is no longer configured.");
  const headers = workerTokenHeader();
  if (!headers["X-Studio-Worker-Token"])
    throw new Error("STUDIO_WORKER_TOKEN is required for the upscale worker.");
  const response = await fetch(`${worker.url}${route}${endpoint}`, {
    signal: AbortSignal.timeout(5000),
    ...options,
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

export async function standaloneInfo(id, { parked } = {}) {
  // A stopped pod cannot report its local files. Admission checks inventory after it starts.
  if (parked) return { upscaleReady: true };
  const engine = workerById(id)?.backend;
  const inventory = await (await request(id)).json();
  if (engine !== "seedvr2")
    return { upscaleReady: inventory.engine === engine && inventory.ready === true };
  const dit = inventory.weights.filter((name) =>
    /^seedvr2_ema_[37]b[-\w]+\.(safetensors|gguf)$/i.test(name),
  );
  const vae = dit.length > 0 ? [vaeFile] : [];
  const info = Object.fromEntries(nodePacks.seedvr2.nodes.map((node) => [node, {}]));
  info.SeedVR2LoadDiTModel = { input: { required: { model: [dit] } } };
  info.SeedVR2LoadVAEModel = { input: { required: { model: [vae] } } };
  return info;
}

export async function standaloneWorkerInfo(worker, loadComfyContext, controller, options) {
  if ((await parkedWorkers(controller, [worker])).has(worker.id))
    return standaloneInfo(worker.id, { parked: true });
  return (await loadComfyContext(worker.id, options)).info;
}

export async function standaloneSource(item) {
  if (!item) throw new Error("The upscale source is no longer in your gallery.");
  if (item.type === "video") {
    const media = mediaParams(item.url);
    const file = media && mediaFile(media.filename, media.subfolder);
    const extension = file && path.extname(file).toLowerCase();
    if (!videoExtensions.includes(extension))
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

export async function submitStandalone(id, jobId, source, plan) {
  const { preScale, resolution, maxResolution, blocksToSwap, tileSize, model } = plan;
  const query = new URLSearchParams({
    extension: source.extension,
    preScale,
    resolution,
    target: plan.target || 0,
    maxResolution,
    blocksToSwap: model?.includes("3b") ? Math.min(blocksToSwap, 32) : blocksToSwap,
    tileSize,
    model: model || "",
    seed: crypto.randomInt(1, 2 ** 31),
  });
  try {
    await request(id, `/${jobId}?${query}`, {
      method: "PUT",
      body: source.file ? fs.createReadStream(source.file) : source.bytes,
      duplex: "half",
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    if (error.status >= 400 && error.status < 500) error.providerRejected = true;
    throw error;
  }
}

export async function waitForStandalone(id, jobId, stopping) {
  const started = Date.now();
  let lastAnswer = started;
  while (true) {
    try {
      // Stop is sent after this runner has confirmed the original PUT was accepted.
      if (stopping()) await stopStandalone(id, jobId);
      const { status, error } = await (await request(id, `/${jobId}`)).json();
      if (status === "failed" && error)
        throw Object.assign(new Error(error), { providerFailed: true });
      lastAnswer = Date.now();
      if (status !== "running") return status;
    } catch (error) {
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

export async function saveStandalone(id, jobId, kind, ownerId) {
  const video = kind === "video";
  const response = await request(id, `/${jobId}?result=1`, {
    signal: AbortSignal.timeout(120_000),
  });
  const subfolder = mediaSubfolder(ownerId);
  const filename = `upscale-${jobId}.${video ? "mp4" : "png"}`;
  const file = mediaPath(filename, subfolder);
  if (!file) throw new Error("The upscale result's name cannot be stored.");
  let dimensions;
  await writeBytesFileAsync(file, Readable.fromWeb(response.body), {
    mode: 0o600,
    async validate(temporary) {
      dimensions = video
        ? await probeVideo(temporary)
        : await sharp(temporary)
            .metadata()
            .catch(() => null);
      if (!dimensions?.width || !dimensions?.height)
        throw Object.assign(new Error("The upscale worker saved an unreadable result."), {
          providerFailed: true,
        });
    },
  });
  return {
    filename,
    ...mediaUrls(filename, subfolder),
    type: kind,
    width: dimensions.width,
    height: dimensions.height,
  };
}

export async function stopStandalone(id, jobId, discard = false) {
  await request(id, `/${jobId}${discard ? "?discard=1" : ""}`, { method: "DELETE" });
}
