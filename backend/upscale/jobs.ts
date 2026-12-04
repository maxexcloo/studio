import { setTimeout as delay } from "node:timers/promises";

import { type UpscaleEngine, upscaleEngines } from "../../shared/upscale.ts";
import { workerUrl } from "../comfy/backends.ts";
import { comfy, comfyOn, normalizeComfyError } from "../comfy/comfy.ts";
import { jobs, setTerminalJob, trackUpscale } from "../comfy/jobs.ts";
import { cancelPrompt, promptTracker } from "../comfy/queue.ts";
import { forgetComfyRun } from "../comfy/traces.ts";
import type { OwnedJob } from "../domain/store.ts";
import { recordUpscale, upscaleEstimate } from "../domain/timings.ts";
import { upscaleWork } from "../domain/upscale-timing.ts";
import { ingestRunResults, removeComfyFiles } from "../gallery/media-store.ts";
import { outputsFrom } from "../gallery/records.ts";
import { deleteGalleryFiles, findGalleryItem, updateGalleryJob } from "../gallery/store.ts";
import type { getCustomWorkflow } from "../generation/custom-workflows.ts";
import { nameSavesForRun, saveIntoStudioFolder } from "../generation/graphs.ts";
import type { referenceImageBytes } from "../reference/references.ts";
import { workerById } from "../runtime/workers.ts";
import {
  availableUpscaleModel,
  faceDetailSource,
  noteWorkerUpscale,
  upscaleGraph,
  upscalePlan,
  upscaleStatus,
} from "./graph.ts";
import {
  saveStandalone,
  standaloneSource,
  submitStandalone,
  waitForStandalone,
} from "./standalone.ts";

type UpscaleItem = Parameters<typeof referenceImageBytes>[0] & {
  id: string;
  prompt?: string;
  model?: string;
  settings?: Record<string, unknown>;
  upscale?: Record<string, unknown>;
};
type UpscaleBody = {
  galleryItemId: string;
  mediaType?: string;
  ownerId?: string;
  engine?: UpscaleEngine;
  target?: number;
  faceDetail?: boolean;
  width?: number;
  height?: number;
  quality?: string;
  imageName?: string;
  prompt?: string;
  sourceModel?: string;
  sourceSettings?: Record<string, unknown>;
};
type UpscalePlan = ReturnType<typeof upscalePlan> & {
  target?: number;
  model?: string;
  engine?: UpscaleEngine;
};
type RunInfo = { info?: Record<string, unknown>; stats?: unknown };
type RunCallbacks = {
  onSubmitting(): void;
  onAccepted(id: string, plan?: UpscalePlan): void;
};
type RecordedRun = Partial<RunCallbacks> & { promptId?: string; plan?: UpscalePlan };
type UpscaleOutput = {
  filename: string;
  url: string;
  thumbnailUrl?: string;
};
type UpscaleTarget = {
  patch(patch: Record<string, unknown>, options?: { persist?: boolean }): void;
  finish(output: UpscaleOutput, plan: UpscalePlan): unknown;
};
type UpscaleRun = {
  promptId: string;
  alive?: () => void;
  progress: { value: number; max: number };
  endAt?: number;
  clock?: ReturnType<typeof trackUpscale>;
};

export function findUpscaleTarget(id: string) {
  return (findGalleryItem({ named: [id] }) as UpscaleItem | undefined) || null;
}

function patchUpscale(
  itemId: string,
  patch: Record<string, unknown>,
  options: { persist?: boolean } = {},
) {
  const item = findUpscaleTarget(itemId);
  if (!item) return false;
  return updateGalleryJob(item.id, { upscale: { ...item.upscale, ...patch } }, options);
}

/** Where an upscale's state and result go: the gallery item, by default. */
function galleryTarget(itemId: string): UpscaleTarget {
  return {
    patch: (patch, options) => patchUpscale(itemId, patch, options),
    finish(output, plan) {
      const saved = patchUpscale(itemId, {
        status: "done",
        progress: null,
        url: output.url,
        thumbnailUrl: output.thumbnailUrl || "",
        outputName: output.filename,
        engine: plan.engine || "seedvr2",
        width: plan.estimatedWidth,
        height: plan.estimatedHeight,
        scale: plan.scale,
        completedAt: new Date().toISOString(),
        error: "",
      });
      if (saved) updateGalleryJob(itemId, { upscaleActive: true });
      return saved;
    },
  };
}

async function finishUpscale(
  target: UpscaleTarget,
  jobId: string,
  output: UpscaleOutput,
  plan: UpscalePlan,
) {
  if ((await target.finish(output, plan)) === false) {
    deleteGalleryFiles([output]);
    setTerminalJob(jobId, { status: "cancelled" });
    return;
  }
  setTerminalJob(jobId, { status: "done", outputs: [output] });
}

/**
 * Listens from before the prompt is queued, so an idle ComfyUI's start is
 * heard and times the upscale. `run.promptId`, once known, guards against
 * strays; `run.clock` is the job's place on the queue's clock (jobs.ts).
 */
function watchUpscaleProgress(
  worker: string | undefined,
  clientId: string,
  target: UpscaleTarget,
  run: UpscaleRun,
) {
  let socket;
  try {
    socket = new WebSocket(
      `${workerUrl(worker).replace(/^http/i, "ws")}/ws?clientId=${encodeURIComponent(clientId)}`,
    );
  } catch {
    return null;
  }
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return;
    try {
      const message = JSON.parse(event.data);
      const data = message.data || {};
      if (data.prompt_id && run.promptId && data.prompt_id !== run.promptId) return;
      run.alive?.();
      if (
        message.type === "execution_start" ||
        message.type === "executing" ||
        message.type === "progress"
      )
        run.clock!.start();
      if (message.type === "execution_success") run.endAt ??= Date.now();
      if (message.type === "progress") {
        run.progress = { value: Number(data.value || 0), max: Number(data.max || 0) };
        target.patch(
          { status: "running", progress: { ...run.progress, ...run.clock!.eta() } },
          { persist: false },
        );
      }
      if (message.type === "execution_interrupted") {
        target.patch({ status: "cancelled", progress: null });
      }
      if (message.type === "execution_error") {
        target.patch({
          status: "failed",
          progress: null,
          error: normalizeComfyError(data.exception_message || "Upscale failed"),
        });
      }
    } catch {
      // Ignore malformed frames from Comfy extensions.
    }
  });
  return socket;
}

/** Runs one upscale on worker `worker`. */
export async function runUpscaleJob(
  worker: string | undefined,
  jobId: string,
  body: UpscaleBody,
  { info, stats }: RunInfo,
  target = galleryTarget(body.galleryItemId),
  recorded: RecordedRun = {},
) {
  let socket: WebSocket | null = null;
  let clock: ReturnType<typeof trackUpscale> | null = null;
  let cancelSent = false;
  try {
    const { graph: built, plan } = recorded.promptId
      ? { graph: null, plan: recorded.plan! }
      : upscaleGraph(body, info, { worker, stats });
    // An account's upscale is saved beside its other outputs, in the owner's folder.
    const graph =
      built &&
      nameSavesForRun(body.ownerId ? saveIntoStudioFolder(built, body.ownerId) : built, jobId);
    target.patch({
      status: "running",
      jobId,
      quality: plan.quality,
      faceDetail: Boolean(body.faceDetail),
      scale: plan.scale,
      startedAt: new Date().toISOString(),
      error: "",
    });
    // How long it should take, from every SeedVR2 upscale here before (domain/upscale-timing.ts).
    const learn = {
      quality: plan.quality,
      model: plan.model || "",
      faceDetail: Boolean(body.faceDetail),
      work: upscaleWork({ width: plan.estimatedWidth, height: plan.estimatedHeight }),
    };
    const estimate = upscaleEstimate(learn);
    const run: UpscaleRun = { promptId: "", progress: { value: 0, max: 0 } };
    clock = trackUpscale(jobId, estimate, (eta) => {
      if (jobs.get(jobId)?.terminalAt) return;
      target.patch(
        { status: "running", progress: { ...run.progress, ...eta } },
        { persist: false },
      );
    });
    run.clock = clock;
    socket = watchUpscaleProgress(worker, jobId, target, run);
    await waitForOpen(socket);
    if (!recorded.promptId) recorded.onSubmitting?.();
    const queued = recorded.promptId
      ? { prompt_id: recorded.promptId }
      : await comfy<{ prompt_id?: string }>(worker, "/prompt", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            prompt: graph,
            client_id: jobId,
            extra_data: { preview_method: "none" },
          }),
        }).catch((error) => {
          if (error.status >= 400 && error.status < 500) error.providerRejected = true;
          throw error;
        });
    if (typeof queued?.prompt_id !== "string" || !queued.prompt_id)
      throw new Error(
        "The worker did not acknowledge the upscale with a prompt ID; checking before any retry.",
      );
    // SQLite records the acknowledged prompt before tracking it or acknowledging any further work.
    recorded.onAccepted?.(queued.prompt_id);
    const cancelling = ["cancelling", "cancelled"].includes(jobs.get(jobId)?.status ?? "");
    jobs.set(jobId, {
      ...jobs.get(jobId),
      status: cancelling ? "cancelling" : "running",
      promptId: queued.prompt_id,
    });
    run.promptId = queued.prompt_id;
    const tracker = promptTracker(queued.prompt_id, { request: comfyOn(worker) });
    run.alive = tracker.alive;
    while (true) {
      const state = jobs.get(jobId)?.status;
      if ((state === "cancelling" || state === "cancelled") && !cancelSent) {
        await cancelPrompt(queued.prompt_id, comfyOn(worker));
        cancelSent = true;
      }
      // A blip in the connection is waited out; a minute of silence or a dropped run ends it.
      const checked = await tracker.check();
      if (checked.state === "reconnecting") {
        await delay(checked.delayMs);
        continue;
      }
      if (checked.state === "done") {
        const outputs = outputsFrom(worker!, {
          outputs: { 9: checked.entry?.outputs?.["9"] || {} },
        });
        let output = outputs.find((item) => item.type === (body.mediaType || "image"));
        if (!output) {
          if (cancelSent) {
            target.patch({ status: "cancelled", progress: null });
            setTerminalJob(jobId, { status: "cancelled" });
            return;
          }
          throw Object.assign(new Error("The upscale ended without a saved result."), {
            providerFailed: true,
          });
        }
        noteWorkerUpscale(worker);
        // ComfyUI as a worker: the upscale moves into Studio media beside its source.
        const moved = await ingestRunResults(worker, [{ output }], body.ownerId || "", {
          strict: true,
        });
        output = moved.results[0].output;
        const comfyCopies = moved.comfyFiles;
        // Learned from, unless its start was never heard.
        const startAt = clock.startAt();
        if (startAt)
          recordUpscale({ ...learn, ms: (run.endAt ?? Date.now()) - startAt, predicted: estimate });
        await finishUpscale(target, jobId, output, plan);
        if (comfyCopies.length) {
          await removeComfyFiles(worker, comfyCopies);
          await forgetComfyRun(worker, { promptIds: [queued.prompt_id] }).catch(() => false);
        }
        socket?.close();
        return;
      }
      await delay(1600);
    }
  } finally {
    socket?.close();
    clock?.end();
  }
}

/** Run a standalone upscale under the same queue lease as a ComfyUI upscale. */
export async function runStandaloneUpscale(
  job: OwnedJob,
  item: UpscaleItem | null | undefined,
  info: RunInfo["info"],
  callbacks: RunCallbacks,
) {
  if (!item)
    throw Object.assign(new Error("The upscale source is no longer in your gallery."), {
      providerFailed: true,
    });
  const target = galleryTarget(item.id);
  const body = job.input.upscaleBody as UpscaleBody;
  const engine = body.engine || "seedvr2";
  const worker = workerById(job.backend);
  if (worker?.backend !== engine)
    throw Object.assign(new Error("The configured upscale engine changed."), {
      providerFailed: true,
    });
  const recorded = job.providerJobId && (job.input.upscalePlan as UpscalePlan | undefined);
  const source = recorded ? null : await standaloneSource(item);
  const plan: UpscalePlan =
    recorded || upscalePlan({ ...body, width: source!.width, height: source!.height });
  if (!recorded) {
    plan.target = body.target;
    plan.model = engine === "seedvr2" ? availableUpscaleModel(plan.quality, info ?? {}) : engine;
  }
  const stopping = () => ["cancelling", "cancelled"].includes(jobs.get(job.id)?.status ?? "");
  let clock: ReturnType<typeof trackUpscale> | undefined;
  try {
    target.patch({
      status: "running",
      jobId: job.id,
      quality: plan.quality,
      faceDetail: false,
      scale: plan.scale,
      startedAt: new Date().toISOString(),
      error: "",
    });
    if (!recorded) {
      const ready =
        engine === "seedvr2" ? upscaleStatus(info, plan.quality).ready : info?.upscaleReady;
      if (!ready) throw new Error(`${upscaleEngines[engine].label} is not ready.`);
      callbacks.onSubmitting();
      // The worker accepts this ID idempotently. Recovery only polls it and never repeats a PUT.
      callbacks.onAccepted(job.id, plan);
      await submitStandalone(worker.id, job.id, source!, plan);
    }
    const learn = {
      quality: plan.quality,
      model: plan.model,
      faceDetail: false,
      work: upscaleWork({ width: plan.estimatedWidth, height: plan.estimatedHeight }),
    };
    const estimate = upscaleEstimate(learn);
    clock = trackUpscale(job.id, estimate, (eta) => {
      if (!jobs.get(job.id)?.terminalAt)
        target.patch(
          { status: "running", progress: { value: 0, max: 0, ...eta } },
          { persist: false },
        );
    });
    clock.start();
    const status = await waitForStandalone(worker.id, job.id, stopping);
    if (status === "cancelled") {
      target.patch({ status: "cancelled", progress: null });
      setTerminalJob(job.id, { status: "cancelled" });
    } else if (status === "done") {
      const output = await saveStandalone(worker.id, job.id, item.type!, job.ownerId);
      await finishUpscale(target, job.id, output, {
        ...plan,
        engine,
        estimatedWidth: output.width,
        estimatedHeight: output.height,
      });
      if (!recorded)
        recordUpscale({ ...learn, ms: Date.now() - Number(clock.startAt()), predicted: estimate });
    } else {
      throw Object.assign(
        new Error(`${upscaleEngines[engine].label} could not upscale this file.`),
        {
          providerFailed: true,
        },
      );
    }
  } finally {
    clock?.end();
  }
}

function waitForOpen(socket: WebSocket | null) {
  if (!socket || socket.readyState === WebSocket.OPEN) return Promise.resolve();
  return new Promise<void>((resolve) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => resolve(), { once: true });
    setTimeout(resolve, 1200);
  });
}

/**
 * Plans one image's upscale, already staged in ComfyUI as `imageName`: the
 * upscale arrow on a finished image. Smart upscale as part of a run is
 * combined-run.ts.
 */
export function prepareUpscale({
  item,
  imageName,
  quality,
  target = 0,
  faceDetail = false,
  customWorkflow = null,
}: {
  item: UpscaleItem;
  imageName?: string;
  quality: string;
  target?: number;
  faceDetail?: boolean;
  customWorkflow?: ReturnType<typeof getCustomWorkflow>;
}) {
  const body = {
    galleryItemId: item.id,
    mediaType: item.type,
    imageName,
    quality,
    target,
    faceDetail: item.type === "image" && faceDetail,
    width: Number(item.width || 0),
    height: Number(item.height || 0),
    prompt: item.prompt || "",
    ...(item.ownerId ? { ownerId: item.ownerId } : {}),
    ...faceDetailSource(item, customWorkflow),
  };
  const plan = upscalePlan(body);
  return { body, plan };
}
