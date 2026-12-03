import { setTimeout as delay } from "node:timers/promises";

import sharp from "sharp";

import { slotMedia } from "../shared/profiles.ts";
import { accountAccessForId } from "./account-store.js";
import { writeCivitaiParameters } from "./civitai/civitai.js";
import { maskBufferFromDataUrl, radianceMask } from "./comfy/inpaint.ts";
import { getCustomWorkflow } from "./custom-workflows.js";
import { describeFailure } from "./domain/failures.ts";
import { generationEstimate, recordGeneration } from "./domain/timings.ts";
import { resolveImageMode } from "./domain/workflow-modes.ts";
import { replaceGalleryJob, updateGalleryJob } from "./gallery/store.js";
import { customWorkflowGraph } from "./graphs.js";
import { jobs, setTerminalJob } from "./jobs.js";
import { noteIngested } from "./media-store.js";
import { warmNewOutputs } from "./media-warmup.js";
import { writeBytesFileAsync } from "./persistence/json-store.ts";
import { mediaPath, mediaSubfolder, mediaUrls } from "./persistence/media-paths.ts";
import {
  RadianceClient,
  fixedVideoSteps,
  imageRequest,
  radianceImageNode,
  radianceVideoNode,
  radianceWorkMs,
  videoFailure,
  videoRequest,
} from "./providers/radiance.ts";
import {
  audioGuideBytesForAccount,
  clipReferenceForAccount,
  preparedReference,
} from "./references.js";
import { logEvent } from "./runtime/crash-log.ts";
import { workerById } from "./workers.js";
import { markWorkflowUsed } from "./workflow-catalogue.js";

const videoPollMs = 2000;
const modelPollMs = 1000;
const activeImages = new Set();
const imageRequests = new Map();

export function stopRadianceImage(id) {
  const request = imageRequests.get(id);
  if (!request) return false;
  // Radiance cancels its image ticket when the requesting connection closes.
  request.abort();
  return true;
}

/** Synchronous images can still save while Studio drains. Videos have their own recovery IDs. */
export async function drainRadianceImages(deadline) {
  const remaining = deadline - Date.now();
  if (remaining > 0 && activeImages.size)
    await Promise.race([
      Promise.allSettled(activeImages),
      delay(remaining, undefined, { ref: false }),
    ]);
}
const stopping = (id) => ["cancelling", "cancelled"].includes(jobs.get(id)?.status);
/** Ended outside the run, as when an administrator restarts Radiance: it saves nothing more. */
const ended = (id) => Boolean(jobs.get(id)?.terminalAt);

/** Slot identity owns conditioning order; reordering a draft never swaps first and last frames. */
export function orderedRadianceReferences(body) {
  const profile = resolveImageMode(
    getCustomWorkflow(body.workflow || body.profileId, body.profileBackend) || {},
    body,
  );
  const references = body.referenceAssets || [];
  const slots = profile?.mediaInputs || [];
  return slots.length
    ? slots.flatMap((slot) =>
        references
          .filter((reference) => reference.slot === slot.id)
          .map((reference) => ({
            ...reference,
            ...(slot.role ? { role: slot.role } : {}),
            ...(slotMedia(slot) !== "image" ? { kind: slotMedia(slot) } : {}),
          })),
      )
    : references;
}

/**
 * The run's references in order: pictures as PNGs with their slots' roles, sized as ComfyUI's
 * staging would size them, and video and audio slots' clips and sounds.
 */
async function referenceImages(body) {
  const account = body.ownerId ? accountAccessForId(body.ownerId) : undefined;
  const images = [];
  for (const reference of orderedRadianceReferences(body)) {
    if (!reference?.assetId) continue;
    if (reference.kind === "video" || reference.kind === "audio") {
      const clip = await clipReferenceForAccount(account, reference.assetId, reference.kind);
      images.push({ ...clip, kind: reference.kind });
      continue;
    }
    const prepared = await preparedReference(account, reference.assetId, body);
    const bytes = await sharp(prepared.buffer).rotate().png().toBuffer();
    images.push({ bytes, role: reference.role });
  }
  return images;
}

/** The run's painted mask as Radiance takes it, over its first picture. */
async function paintedMask(body, references) {
  if (!body.inpaint?.mask || !references.length) return null;
  return radianceMask(sharp, references[0].bytes, maskBufferFromDataUrl(body.inpaint.mask));
}

/** One output into Studio media, as a ComfyUI output moved there would read. */
async function storeOutput(id, index, bytes, type, ownerId) {
  const subfolder = mediaSubfolder(ownerId);
  const filename = `radiance-${id}-${index}.${type === "video" ? "mp4" : "png"}`;
  const file = mediaPath(filename, subfolder);
  if (!file) throw new Error("This output's name cannot be stored.");
  await writeBytesFileAsync(file, bytes, { mode: 0o600 });
  const urls = mediaUrls(filename, subfolder);
  return {
    ...urls,
    filename,
    type,
  };
}

function showProgress(id, phase, progress = {}) {
  if (ended(id)) return;
  jobs.set(id, {
    ...jobs.get(id),
    progress: {
      value: 0,
      max: 0,
      steps: false,
      node: "",
      phase,
      ...progress,
    },
  });
}

function cancelledRun(id) {
  updateGalleryJob(id, { status: "cancelled" });
  setTerminalJob(id, { status: "cancelled" });
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const transient = (error) => !error.status || error.status >= 500 || error.status === 429;

/** Radiance exposes residency per model. Sampling start for an individual image is unavailable. */
async function timeModelLoad(id, client, model, marks, signal) {
  while (!signal.aborted && !ended(id)) {
    const models = await Promise.resolve()
      .then(() => client.models(AbortSignal.any([signal, AbortSignal.timeout(2000)])))
      .catch(() => []);
    if (signal.aborted) return;
    const state = models.find((entry) => entry.id === model)?.state;
    if (state) {
      const now = Date.now();
      marks.initialModelState ??= state;
      if (state === "loading") {
        marks.loading ??= now;
        showProgress(id, "Loading Model");
      }
      if (state === "resident") {
        marks.ready = now;
        if (marks.initialModelState !== "resident") marks.resident = now;
        return;
      }
      if (state !== "loading") showProgress(id, "Waiting for Model");
    }
    await delay(modelPollMs, undefined, { signal }).catch(() => undefined);
  }
}

async function withModelTiming(id, client, model, marks, request, estimate) {
  if (!marks) return request;
  const timing = new AbortController();
  void (async () => {
    await timeModelLoad(id, client, model, marks, timing.signal);
    if (marks.ready === undefined || estimate === undefined || timing.signal.aborted) return;
    showProgress(id, "Generating");
    if (!estimate?.trusted || !estimate.totalMs) return;
    const steps = estimate.steps > 0 && estimate.stepMs ? estimate.steps : 0;
    const endsAt = marks.ready + estimate.totalMs;
    while (!timing.signal.aborted && !ended(id)) {
      const now = Date.now();
      const elapsed = now - marks.ready;
      const max = steps || 100;
      const units = steps ? elapsed / estimate.stepMs : (elapsed * max) / estimate.totalMs;
      showProgress(id, "Generating", {
        value: Math.min(max - 1, Math.floor(units)),
        max,
        steps: Boolean(steps),
        estimated: true,
        ...(now < endsAt ? { endsAt } : {}),
      });
      if (now >= endsAt) return;
      await delay(modelPollMs, undefined, { signal: timing.signal }).catch(() => undefined);
    }
  })();
  try {
    return await request;
  } finally {
    timing.abort();
  }
}

/**
 * Follows an accepted video to its MP4 or waits for the worker to confirm cancellation.
 * `marks` takes when Radiance accepted the video and when it completed.
 */
async function runVideo(id, client, record, save, body, pollMs, marks) {
  let video;
  if (record.videoId) video = await client.video(record.videoId);
  else {
    video = await withModelTiming(id, client, record.values.model, marks, client.createVideo(body));
    if (marks) marks.created = Date.now();
    record.videoId = video.id;
    save();
  }
  jobs.set(id, { ...jobs.get(id), promptId: record.videoId });
  let firstStep;
  let lastStep;
  let endsAt;
  while (video.status !== "completed") {
    if (ended(id)) throw new Error("Ended outside the run.");
    const failure = videoFailure(video);
    if (stopping(id)) {
      if (["cancelled", "canceled"].includes(video.status) || video.error?.code === "cancelled")
        return cancelledRun(id);
      // Deleting the ID signals the driver. The missing-ID path waits for worker idle.
      if (!failure) await client.deleteVideo(record.videoId);
    }
    if (failure) throw Object.assign(new Error(failure), { terminal: true });
    const percent = Number(video.progress) || 0;
    const steps = Number(video.steps_total) || 0;
    const value = Number(video.steps_done) || 0;
    if (video.status === "queued") showProgress(id, "Waiting for Execution");
    else if (percent >= 90 || (steps && value >= steps))
      showProgress(id, "Decoding", { value: Math.min(99, percent), max: 100 });
    else if (steps && value > 0) {
      const now = Date.now();
      firstStep ??= { at: now, value };
      if (lastStep !== value && value > firstStep.value) {
        const stepMs = (now - firstStep.at) / (value - firstStep.value);
        endsAt = now + Math.round((steps - value) * stepMs);
      }
      lastStep = value;
      showProgress(id, "Generating", {
        value,
        max: steps,
        steps: true,
        ...(endsAt > now ? { endsAt } : {}),
      });
    } else showProgress(id, "Generating", { value: percent, max: percent ? 100 : 0 });
    await pause(pollMs);
    try {
      video = await client.video(record.videoId);
    } catch (error) {
      if (!transient(error)) throw error;
      showProgress(id, "Reconnecting");
    }
  }
  if (marks) marks.completed = Date.now();
  showProgress(id, "Saving");
  return [await client.videoContent(record.videoId)];
}

const span = (from, to) => (from && to && to >= from ? Math.round(to - from) : undefined);

/** The stages Studio saw, for Details › Timing; each only when it was measured. */
function radianceTiming(body, marks) {
  const stages = {
    queueMs: span(body.queuedAt, body.startedAt),
    setupMs: span(marks.start, marks.sent),
    loadMs: span(marks.sent, marks.created || marks.resident),
    samplingMs: span(
      marks.created || marks.resident || marks.sent,
      marks.completed || marks.received,
    ),
    downloadMs: span(marks.completed, marks.received),
    saveMs: span(marks.received, marks.saved),
    runMs: span(marks.sent, marks.received),
  };
  return Object.fromEntries(Object.entries(stages).filter(([, ms]) => ms !== undefined));
}

/**
 * Radiance images have no remote job record. Stop disconnects the request and recovery waits for
 * idle. Videos keep their provider ID and exact submitted body in the existing
 * provider journal, and are deleted only after their outputs and gallery records are durable.
 */
export async function runRadianceJob(id, body, worker, options) {
  const run = runRadiance(id, body, worker, options);
  if (body.kind !== "image") return run;
  activeImages.add(run);
  try {
    return await run;
  } finally {
    activeImages.delete(run);
  }
}

async function runRadiance(
  id,
  body,
  worker,
  { store, client = new RadianceClient(worker.url), pollMs = videoPollMs, recovered = false } = {},
) {
  const ownerId = body.ownerId || "";
  let record = store?.providerRecord(ownerId, id);
  if (!recovered && !record?.videoId && !record?.outputs?.length) record = undefined;
  let imageTimingBody;
  let imageEstimate;
  const save = () => store?.saveProviderRecord(ownerId, id, record);
  // A recovered run's earlier stages happened in another process, so only a fresh run is timed.
  const marks = recovered ? null : { start: Date.now() };
  try {
    if (!record) {
      if (stopping(id)) return cancelledRun(id);
      const graph = await customWorkflowGraph(body);
      const node = Object.values(graph).find((item) =>
        [radianceImageNode, radianceVideoNode].includes(item?.class_type),
      );
      if (!node) throw new Error("This model's Radiance backend has no Radiance node.");
      record = {
        body,
        video: node.class_type === radianceVideoNode,
        values: node.inputs,
        family: getCustomWorkflow(body.workflow, body.profileBackend)?.family,
        outputs: [],
      };
      save();
    }
    jobs.set(id, {
      ...jobs.get(id),
      status: stopping(id) ? "cancelling" : "running",
      promptId: record.videoId || `radiance-${id}`,
    });
    let outputs = record.outputs;
    if (!outputs.length) {
      let made;
      if (record.videoId) made = await runVideo(id, client, record, save, undefined, pollMs);
      else {
        const references = await referenceImages(record.body);
        const guide = record.video ? record.body.audioGuide : undefined;
        const audioGuide = guide && {
          bytes: await audioGuideBytesForAccount(
            ownerId ? accountAccessForId(ownerId) : undefined,
            guide.assetId,
          ),
          frame: guide.frame,
        };
        const request = record.video
          ? videoRequest(record.values, references, audioGuide)
          : imageRequest(
              record.values,
              references.map((reference) => reference.bytes),
              record.family,
              {
                mask: await paintedMask(record.body, references),
                transparent: record.body.transparent === true,
              },
            );
        if (stopping(id)) return cancelledRun(id);
        showProgress(id, "Waiting for Model");
        if (marks) marks.sent = Date.now();
        if (record.video)
          made = await runVideo(id, client, record, save, request.body, pollMs, marks);
        else {
          imageTimingBody = {
            ...record.body,
            model: record.values.model,
            family: undefined,
            profileBackend: undefined,
            steps: record.values.steps,
          };
          imageEstimate = generationEstimate(imageTimingBody, { radiance: true, warm: true });
          const controller = new AbortController();
          imageRequests.set(id, controller);
          try {
            made = await withModelTiming(
              id,
              client,
              record.values.model,
              marks,
              client.images(
                request.route,
                request.body,
                AbortSignal.any([controller.signal, AbortSignal.timeout(radianceWorkMs)]),
              ),
              imageEstimate,
            );
          } catch (error) {
            if (!controller.signal.aborted) throw error;
            if (!ended(id)) jobs.delete(id);
            return;
          } finally {
            imageRequests.delete(id);
          }
        }
        if (marks) marks.received = Date.now();
      }
      if (ended(id)) return;
      showProgress(id, "Saving");
      // Keep accepted bytes in this process while local storage is unavailable.
      for (const [index, bytes] of made.entries()) {
        for (;;) {
          try {
            const output = await storeOutput(
              id,
              index,
              bytes,
              record.video ? "video" : "image",
              ownerId,
            );
            outputs[index] = output;
            save();
            break;
          } catch {
            showProgress(id, "Waiting to save");
            await pause(pollMs);
          }
        }
      }
    }
    showProgress(id, "Saving");
    // Radiance derives each image's seed from its position in the request.
    const seed = Number(record.values?.seed);
    const imageSeed = !record.video && Number.isInteger(seed) ? BigInt(seed) : null;
    const delivered = outputs.map((output, index) => ({
      ...output,
      ...(imageSeed === null ? {} : { seed: String(imageSeed + BigInt(index)) }),
      ...(record.body.autoUpscale
        ? {
            upscale: {
              status: "failed",
              quality: record.body.autoUpscale.quality,
              progress: null,
              error: "Smart upscale needs a separate ComfyUI run. Choose Upscale on this result.",
            },
          }
        : {}),
    }));
    await writeCivitaiParameters(delivered, record.body);
    warmNewOutputs(outputs);
    if (marks?.received) {
      marks.saved = Date.now();
      jobs.set(id, { ...jobs.get(id), timing: radianceTiming(record.body, marks) });
    }
    const steps = record.video
      ? (fixedVideoSteps(String(record.values.model || "")) ?? Number(record.values.steps))
      : undefined;
    const savedBody = steps > 0 ? { ...record.body, steps } : record.body;
    const completed = await replaceGalleryJob(id, delivered, savedBody, jobs);
    if (marks) marks.published = Date.now();
    markWorkflowUsed(record.body.profileId || record.body.model || record.body.workflow || "");
    setTerminalJob(id, { status: "done", outputs: completed });
    noteIngested([id]);
    const runMs = span(marks?.ready, marks?.received);
    if (imageTimingBody && runMs > 0) {
      const steps = Number(imageTimingBody.steps) || 0;
      recordGeneration({
        body: imageTimingBody,
        result: {
          runMs,
          ...(steps > 0 ? { steps, stepMs: runMs / steps, setupMs: 0, tailMs: 0 } : {}),
        },
        predicted: imageEstimate,
        radiance: true,
        warm: true,
      });
    }
    if (record.videoId) await client.deleteVideo(record.videoId).catch(() => null);
  } catch (error) {
    if (ended(id)) return;
    if (error.status === 404 && record?.videoId && !record.outputs?.length) {
      const job = store?.job(ownerId, id);
      if (job?.cancelRequested || job?.stallTimeout || stopping(id)) {
        const idle = await client.idle();
        if (ended(id)) return;
        if (idle) return cancelledRun(id);
        jobs.delete(id);
        return;
      }
      if (job && !job.retried && /^Radiance: no model holds \/v1\/videos\//i.test(error.message)) {
        // The replacement worker lost the accepted ID. Recovery waits for idle and keeps the seed.
        delete record.videoId;
        save();
        jobs.delete(id);
        return;
      }
    }
    if (
      record &&
      !error.terminal &&
      error.status !== 404 &&
      (record.videoId || record.outputs?.length)
    ) {
      // Queue recovery retries this journal, never another provider submission.
      jobs.delete(id);
      return;
    }
    const failure = describeFailure({ message: error.message });
    // Radiance refuses an adapter when host memory (its pinned pools or the cgroup) leaves too
    // little headroom; a restart frees it. Incompatible adapters fail differently and stay terminal.
    const loraHostPressure =
      /^Radiance: loras: .* more is still to be allocated\b.*\(--host-headroom-mib\)/i.test(
        error.message,
      );
    if (
      loraHostPressure ||
      /cannot be pinned|startup failed with out of memory/i.test(failure.summary)
    )
      store?.rememberMemoryFailure(ownerId, id, failure.summary);
    publishFailure(id, failure);
  } finally {
    if (marks?.sent)
      logEvent("Radiance job timing", {
        job: id,
        worker: worker.id,
        model: record.values.model,
        status: jobs.get(id)?.status ?? "recovering",
        sentAt: marks.sent,
        initialModelState: marks.initialModelState,
        modelLoadingAt: marks.loading,
        modelResidentAt: marks.resident,
        providerAcceptedAt: marks.created,
        // The video POST includes loading. Images have only a model-level residency observation.
        providerWaitMs: span(marks.sent, marks.created ?? marks.resident),
        modelLoadMs: span(marks.loading, marks.resident),
        requestMs: span(marks.sent, marks.received),
        saveMs: span(marks.received, marks.published),
      });
  }
}

function publishFailure(id, failure) {
  setTerminalJob(id, { status: "failed", error: failure.summary, failure });
  updateGalleryJob(id, { status: "failed", filename: failure.title, failure });
}

/**
 * Pick up durable output, or allow one new attempt when nothing recoverable was recorded: at once
 * if nothing was sent, otherwise once the worker confirms it is idle.
 */
export async function recoverRadianceJob(job, store, client) {
  const record = store.providerRecord(job.ownerId, job.id);
  const body = record?.body;
  const worker = workerById(job.backend);
  if (!record?.videoId && !record?.outputs?.length && !job.memoryRecovery) {
    if (body && !(await (client || (worker && new RadianceClient(worker.url)))?.idle()))
      return /** @type {const} */ ({
        status: "starting",
        reason:
          job.cancelRequested || job.stallTimeout
            ? "Waiting for Radiance to confirm the generation has stopped."
            : "Waiting for its worker to finish the interrupted run.",
      });
    const seed = record?.values?.seed;
    return /** @type {const} */ ({
      status: "queued",
      restartInterrupted: /^\d+$/.test(String(seed ?? "")) ? { seed: String(seed) } : {},
      reason: "Studio restarted during this job's last run.",
    });
  }
  jobs.set(job.id, {
    ownerId: job.ownerId || undefined,
    comfyBackend: job.backend,
    status: job.cancelRequested || job.stallTimeout ? "cancelling" : "running",
    promptId: record?.videoId || job.providerJobId,
  });
  if (job.memoryRecovery) publishFailure(job.id, describeFailure({ message: job.memoryRecovery }));
  else void runRadianceJob(job.id, body, { url: worker.url }, { store, recovered: true });
}
