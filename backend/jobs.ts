import { type QueueMedia, type QueueProgress, finishedItemStatuses } from "../shared/queue.ts";
import { writeCivitaiParameters } from "./civitai/civitai.js";
import { workerUrl } from "./comfy/backends.js";
import { comfy, comfyOn, normalizeComfyError, noteComfyReachable } from "./comfy/comfy.js";
import { cancelPrompt, promptTracker } from "./comfy/queue.ts";
import { forgetComfyRun } from "./comfy/traces.js";
import { describeFailure } from "./domain/failures.ts";
import { RunTimer, completedTiming, remainingMs, slowSteps } from "./domain/generation-timing.ts";
import { nextProgress } from "./domain/progress-phase.ts";
import type { Store } from "./domain/store.ts";
import {
  generationEstimate,
  generationWarm,
  recordGeneration,
  recordUpscale,
  upscaleEstimate,
} from "./domain/timings.ts";
import { upscaleLeftMs, upscaleWork } from "./domain/upscale-timing.ts";
import type { Graph } from "./domain/workflow-modes.ts";
import { generationSettings, outputsFrom } from "./gallery/records.ts";
import { replaceGalleryJob, updateGalleryJob, updateGalleryJobPreviews } from "./gallery/store.js";
import { customWorkflowGraph, nameSavesForRun } from "./graphs.ts";
import {
  ingestRunResults,
  noteIngested,
  removeComfyFiles,
  temporaryInputFiles,
} from "./media-store.ts";
import { warmNewOutputs } from "./media-warmup.ts";
import { runRadianceJob } from "./radiance-jobs.ts";
import { missedUpscaleState, pairRunOutputs, runUpscaleState } from "./upscale/combined-run.ts";
import { noteWorkerUpscale } from "./upscale/graph.ts";
import { defaultWorkerId, isRadianceWorker, workerById } from "./workers.ts";
import { markWorkflowUsed } from "./workflow-catalogue.ts";

type Job = Record<string, unknown> & {
  status?: string;
  ownerId?: string;
  comfyBackend?: string;
  promptId?: string;
  items?: QueueMedia[];
  outputs?: QueueMedia[];
  progress?: (QueueProgress & { node?: string }) | null;
  preview?: string;
  previews?: string[];
  failure?: ReturnType<typeof describeFailure>;
  terminalAt?: number;
  recovered?: boolean;
};
type Body = Parameters<typeof runRadianceJob>[1] & { comfyBackend: string };
type JobOptions = { prepare?: ((graph: Graph) => Promise<PreparedUpscale>) | null; store?: Store };
type Pair = { base: string; upscale: string };
type PreparedUpscale = {
  quality?: string;
  skipped?: string;
  graph?: Graph;
  pairs?: Pair[];
  faceDetail?: boolean;
  plan?: { estimatedWidth?: number; estimatedHeight?: number; model?: string } | null;
};
type Output = QueueMedia & { url?: string; type?: string; thumbnailUrl?: string };
type RunResult = { output: Output; upscale: Output | null; paired: boolean };
type Missed = { cancelled?: boolean; error?: string };
type UpscaleClock = {
  estimate: ReturnType<typeof upscaleEstimate>;
  learn?: Parameters<typeof upscaleEstimate>[0];
  startAt: number | null;
  endAt?: number | null;
};
type Timing = {
  kind?: "upscale";
  timer?: RunTimer | null;
  estimate?: ReturnType<typeof generationEstimate>;
  warm?: boolean;
  upscale?: UpscaleClock;
  upscaling?: boolean;
  onEta?: (endsAt: number | null) => void;
};
type WorkerRun = {
  worker: string;
  promptId: string | null;
  wake: (() => void) | null;
  alive: (() => void) | null;
  pairs: Pair[];
  saved: Map<string, Record<string, unknown>>;
  missed: Missed | null;
  finished?: boolean;
  progressBefore?: QueueProgress | null;
};
type WorkerFailure = {
  exception_message?: string;
  node_type?: string;
  node_id?: string | number;
  exception_type?: string;
  traceback?: unknown;
};
type HistoryEntry = {
  outputs?: Record<string, unknown>;
  status?: { status_str?: string; messages?: [string, WorkerFailure][] };
};
type WorkerError = Error & {
  raw?: string;
  status?: number;
  comfyFailure?: WorkerFailure;
  noOutput?: boolean;
};

export const jobs = new Map<string, Job>();
const previewSlots = new Map<string, { buffer: Buffer; timer: NodeJS.Timeout | null }>();
const terminalCleanupTimers = new Map<string, NodeJS.Timeout>();
const previewIntervalMs = 500;
const terminalJobTtlMs = 5 * 60 * 1000;

function clearPreviewSlot(id: string) {
  const slot = previewSlots.get(id);
  if (slot?.timer) clearTimeout(slot.timer);
  previewSlots.delete(id);
}

export function setTerminalJob(id: string, patch: Job) {
  clearPreviewSlot(id);
  const current = jobs.get(id) || {};
  const next = {
    ...current,
    ...patch,
    preview: undefined,
    previews: undefined,
    prompt: undefined,
    items: undefined,
    terminalAt: Date.now(),
  };
  jobs.set(id, next);
  const previousTimer = terminalCleanupTimers.get(id);
  if (previousTimer) clearTimeout(previousTimer);
  const timer = setTimeout(() => {
    if (jobs.get(id)?.terminalAt === next.terminalAt) jobs.delete(id);
    terminalCleanupTimers.delete(id);
  }, terminalJobTtlMs);
  timer.unref?.();
  terminalCleanupTimers.set(id, timer);
  return next;
}

function binaryPreviewBuffer(data: unknown) {
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (Buffer.isBuffer(data)) return data;
  return null;
}

async function previewBuffer(data: unknown) {
  const buffer = binaryPreviewBuffer(data);
  if (buffer) return buffer;
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return Buffer.from(await data.arrayBuffer());
  }
  return null;
}

function applyPreviewBuffer(id: string, buffer: Buffer) {
  if (!buffer || buffer.length < 8) return false;
  const eventType = buffer.readUInt32BE(0);
  if (eventType !== 1 && eventType !== 4) return false;
  let mime = "image/jpeg";
  let image = buffer.subarray(8);
  if (eventType === 1) {
    const imageType = buffer.readUInt32BE(4);
    mime = imageType === 2 ? "image/png" : "image/jpeg";
  } else {
    const metadataLength = buffer.readUInt32BE(4);
    const metadataStart = 8;
    const imageStart = metadataStart + metadataLength;
    if (imageStart > buffer.length) return true;
    try {
      const metadata = JSON.parse(buffer.subarray(metadataStart, imageStart).toString("utf8"));
      if (typeof metadata.image_type === "string") mime = metadata.image_type;
    } catch {
      // Keep default mime when metadata is not parseable.
    }
    image = buffer.subarray(imageStart);
  }
  if (image.length < 16) return true;
  const preview = `data:${mime};base64,${image.toString("base64")}`;
  const current = jobs.get(id) || {};
  jobs.set(id, { ...current, preview });
  if ((current.items?.length || 1) <= 1) updateGalleryJob(id, { preview }, { persist: false });
  return true;
}

function queueLatestPreview(id: string, buffer: Buffer) {
  if (!buffer) return;
  const current = previewSlots.get(id);
  if (current) {
    current.buffer = buffer;
    return;
  }
  const slot: { buffer: Buffer; timer: NodeJS.Timeout | null } = { buffer, timer: null };
  slot.timer = setTimeout(() => {
    previewSlots.delete(id);
    applyPreviewBuffer(id, slot.buffer);
  }, previewIntervalMs);
  slot.timer.unref?.();
  previewSlots.set(id, slot);
}

function applyExecutedOutputPreviews(
  worker: string,
  id: string,
  output: Record<string, unknown> = {},
) {
  const outputs = outputsFrom(worker, { outputs: { executed: output } });
  if (!outputs.length) return false;
  const previews = outputs.map((item) => item.url);
  const current = jobs.get(id) || {};
  const nextPreviews = [...(Array.isArray(current.previews) ? current.previews : [])];
  previews.forEach((preview, index) => {
    if (preview) nextPreviews[index] = preview;
  });
  jobs.set(id, { ...current, previews: nextPreviews });
  updateGalleryJobPreviews(id, nextPreviews);
  return true;
}

/**
 * Each generation's clock: what ComfyUI has reported of it so far, and what
 * it was expected to take. Progress then carries endsAt (server time) so every
 * tile can count down, and jobs waiting behind it know when their turn comes.
 */
const runTimings = new Map<string, Timing>();

/**
 * How long is left of a job, or null when there is nothing honest to say: a
 * generation by its live steps and learned estimate, plus its Smart upscale
 * when it has one; an upscale by what SeedVR2 has taken here before
 * (domain/upscale-timing.ts). Once the upscale is running, its own clock is all that is left.
 */
function leftMsFor(timing: Timing, now = Date.now()) {
  const up = timing.upscale || null;
  if (up && !up.estimate?.trusted) return null;
  if (up?.startAt) return upscaleLeftMs(up.estimate, up.startAt, now);
  const upscaleMs = up?.estimate?.totalMs ?? 0;
  if (timing.kind === "upscale") return upscaleMs;
  const generation =
    timing.timer && timing.timer.runAt !== null
      ? remainingMs(timing.timer, timing.estimate, now)
      : timing.estimate?.trusted
        ? timing.estimate.totalMs
        : null;
  return generation === null ? null : generation + upscaleMs;
}

/** When a job's run started in ComfyUI (its generation, or a lone upscale), or null while it waits. */
function startedAt(timing: Timing) {
  if (timing.timer && timing.timer.runAt !== null) return timing.timer.runAt;
  return timing.kind === "upscale" ? timing.upscale?.startAt || null : null;
}

/** Progress with when the job should end, or without when there is nothing honest to say. */
function withEta(id: string, progress: QueueProgress | null | undefined, now = Date.now()) {
  const timing = runTimings.get(id);
  const { endsAt: _endsAt, runStartedAt: _runStartedAt, ...plain } = progress || {};
  // The picture is saved and Smart upscale is working on it.
  const upscaling = timing?.upscaling ? { upscaling: true } : {};
  if (!timing?.timer) return { ...plain, ...upscaling };
  const left = leftMsFor(timing, now);
  if (left === null) return { ...plain, ...upscaling };
  const started = startedAt(timing);
  return {
    ...plain,
    ...upscaling,
    endsAt: Math.round(now + left),
    ...(started !== null ? { runStartedAt: started } : {}),
  };
}

/**
 * When each job still waiting in ComfyUI's queue should be done: after the
 * ones ahead of it. The chain stops at the first job whose length is unknown
 * (a model or upscale without a trusted estimate), since everything behind it
 * would be a guess.
 */
function refreshQueueEstimates(now = Date.now(), { apply = true, backend = "" } = {}) {
  const queues = new Map<string | undefined, { cursor: number; known: boolean }>();
  for (const [id, job] of jobs) {
    if (!["queued", "running", "cancelling"].includes(job.status ?? "")) continue;
    const key = job.comfyBackend || defaultWorkerId();
    if (!queues.has(key)) queues.set(key, { cursor: now, known: true });
    const queue = queues.get(key)!;
    const timing = runTimings.get(id);
    if (!timing) {
      queue.known = false;
      continue;
    }
    const left = leftMsFor(timing, now);
    if (startedAt(timing) !== null || timing.upscale?.startAt) {
      if (left === null) queue.known = false;
      else queue.cursor = Math.max(queue.cursor, now + left);
      if (apply && timing.kind === "upscale")
        timing.onEta?.(left === null ? null : Math.round(now + left));
      continue;
    }
    const endsAt = queue.known && left !== null ? Math.round(queue.cursor + left) : null;
    if (endsAt) queue.cursor = endsAt;
    else queue.known = false;
    if (!apply) continue;
    if (timing.kind === "upscale") {
      timing.onEta?.(endsAt);
      continue;
    }
    const previous = job.progress?.endsAt;
    if (endsAt ? previous && Math.abs(previous - endsAt) < 2000 : previous === undefined) continue;
    const { endsAt: _endsAt, ...rest } = job.progress || { value: 0, max: 0 };
    const progress = endsAt ? { ...rest, endsAt } : rest;
    jobs.set(id, { ...job, progress });
    updateGalleryJob(id, { progress }, { persist: false });
  }
  const queue = queues.get(backend);
  return !queue || queue.known ? (queue?.cursor ?? now) : null;
}

/**
 * An upscale from the gallery's arrow joins the queue's clock: `onEta` hears
 * when it should be done (or null) whenever that moves by more than a moment.
 * Returns its clock: `start()` once ComfyUI starts it, `end()` when it is over.
 * @param {string} jobId
 * @param {ReturnType<typeof import("./domain/timings.ts").upscaleEstimate>} estimate
 * @param {(eta: {endsAt?: number, runStartedAt?: number}) => void} onEta
 */
export function trackUpscale(
  jobId: string,
  estimate: ReturnType<typeof upscaleEstimate>,
  onEta: (eta: QueueProgress) => void = () => {},
) {
  let last: number | null | undefined;
  const timing: Timing & { upscale: UpscaleClock } = {
    kind: "upscale",
    upscale: { estimate, startAt: null },
    onEta(endsAt) {
      if (endsAt === last || (endsAt && last && Math.abs(endsAt - last) < 2000)) return;
      last = endsAt;
      onEta(
        endsAt
          ? { endsAt, ...(timing.upscale.startAt ? { runStartedAt: timing.upscale.startAt } : {}) }
          : {},
      );
    },
  };
  runTimings.set(jobId, timing);
  refreshQueueEstimates();
  return {
    start(at = Date.now()) {
      if (timing.upscale.startAt) return;
      timing.upscale.startAt = at;
      last = undefined;
      refreshQueueEstimates();
    },
    /** The clock fields for a progress patch. */
    eta() {
      return last
        ? {
            endsAt: last,
            ...(timing.upscale.startAt ? { runStartedAt: timing.upscale.startAt } : {}),
          }
        : {};
    },
    startAt: () => timing.upscale.startAt,
    end() {
      runTimings.delete(jobId);
      refreshQueueEstimates();
    },
  };
}

/** When Studio's own queue should be clear (now, when empty), or null when a job in it has no known length. */
export function queueClearsAt(now: number, backend: string) {
  return refreshQueueEstimates(now, { apply: false, backend });
}

function openProgressSocket(worker: string, id: string) {
  const wsUrl = workerUrl(worker).replace(/^http/i, "ws");
  let socket;
  try {
    socket = new WebSocket(`${wsUrl}/ws?clientId=${encodeURIComponent(id)}`);
  } catch {
    return null;
  }
  socket.binaryType = "arraybuffer";
  return socket;
}

function waitForSocketOpen(socket: WebSocket | null) {
  if (!socket || socket.readyState === WebSocket.OPEN) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => resolve();
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", done, { once: true });
    setTimeout(done, 1200);
  });
}

function sendSocketFeatureFlags(socket: WebSocket | null) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.send(
      JSON.stringify({ type: "feature_flags", data: { supports_preview_metadata: true } }),
    );
  } catch {
    // Preview frames are optional; generation should still continue.
  }
}

/**
 * Listens from before the prompt is queued: on an idle ComfyUI the run starts
 * at once, and its start is what times the setup. The socket belongs to this
 * job alone; `run.promptId`, once known, only guards against strays.
 */
function watchProgress(id: string, run: WorkerRun, socket: WebSocket | null, graph: Graph = {}) {
  if (!socket) return null;
  const terminal = () => {
    const job = jobs.get(id);
    return !job || job.terminalAt || finishedItemStatuses.has(job.status ?? "");
  };
  socket.addEventListener("message", async (event) => {
    if (terminal()) return;
    try {
      const buffer = await previewBuffer(event.data);
      // Delivery can finish while a binary frame is being decoded, before cleanup closes the socket.
      if (terminal()) return;
      if (buffer) {
        queueLatestPreview(id, buffer);
        return;
      }
    } catch {
      // Ignore malformed binary frames.
    }
    if (typeof event.data !== "string") {
      return;
    }
    try {
      const message = JSON.parse(event.data);
      const data = message.data || {};
      if (data.prompt_id && run.promptId && data.prompt_id !== run.promptId) return;
      // Anything ComfyUI says on this socket shows it is still there.
      run.alive?.();
      noteComfyReachable(run.worker);
      const timing = runTimings.get(id);
      if (timing?.timer) {
        timing.timer.note(message);
        // Leaving the queue: whether the model is loaded is now known, and so is the wait behind.
        if (message.type === "execution_start") {
          const body = jobBodies.get(id);
          timing.warm = generationWarm(body);
          timing.estimate = generationEstimate(body, { warm: timing.warm });
        }
      }
      const current = jobs.get(id) || {};
      const next = nextProgress(graph, message, current.progress);
      if (next) {
        const progress = withEta(id, next);
        // A cancel asked for meanwhile stands; progress must not turn it back into running.
        jobs.set(id, {
          ...current,
          status:
            current.status === "cancelling" || current.status === "cancelled"
              ? current.status
              : "running",
          progress,
        });
        updateGalleryJob(id, { status: "pending", progress }, { persist: false });
        refreshQueueEstimates();
      }
      if (message.type === "executed" && data.output) {
        applyExecutedOutputPreviews(run.worker, id, data.output);
        // The picture is saved and Smart upscale takes over: from here a stop keeps the picture.
        if (run.pairs?.some((pair) => pair.base === String(data.node))) {
          run.saved.set(String(data.node), data.output);
          if (timing) {
            timing.upscaling = true;
            // The upscale's clock starts with the first picture it can work on.
            if (timing.upscale) timing.upscale.startAt ??= Date.now();
          }
          const job = jobs.get(id);
          if (job && !job.terminalAt) {
            const progress = withEta(id, job.progress);
            jobs.set(id, { ...job, keepsPicture: true, progress });
            updateGalleryJob(id, { progress }, { persist: false });
            refreshQueueEstimates();
          }
        }
      }
      // Finished: look for the images now rather than at the next poll.
      if (
        message.type === "execution_success" ||
        (message.type === "executing" && (data.node === null || data.node === undefined))
      ) {
        if (timing?.upscale?.startAt) timing.upscale.endAt ??= Date.now();
        // Remembered as well as woken: a finish that lands mid-check must not wait out a full poll.
        run.finished = true;
        run.wake?.();
      }
      // Stopped or failed while upscaling: runJob delivers the saved picture instead.
      if (
        (message.type === "execution_interrupted" || message.type === "execution_error") &&
        run.saved?.size
      ) {
        run.missed =
          message.type === "execution_interrupted"
            ? { cancelled: true }
            : { error: normalizeComfyError(data.exception_message || "") };
        run.wake?.();
        return;
      }
      if (message.type === "execution_interrupted") {
        jobs.set(id, { ...jobs.get(id), status: "cancelling" });
        run.finished = true;
        run.wake?.();
      }
      if (message.type === "execution_error") {
        const failure = describeFailure({
          message: data.exception_message,
          nodeType: data.node_type,
          nodeId: data.node_id,
          exceptionType: data.exception_type,
          traceback: data.traceback,
        });
        setTerminalJob(id, { status: "failed", error: failure.summary, failure });
        updateGalleryJob(id, { status: "failed", filename: failure.title, failure });
      }
    } catch {
      // Ignore malformed websocket messages from Comfy extensions.
    }
  });
  return socket;
}

// What each running job asked for, so a failure can be read against it.
const jobBodies = new Map<string, Body>();

/**
 * Waits before the next look at ComfyUI; a finished-run message on the socket ends the wait early.
 * Once the run has finished, history can lag the message by a moment, so it is checked again soon.
 */
const FINISHED_POLL_MS = 150;
async function pause(run: WorkerRun, ms: number) {
  if (run.finished) ms = Math.min(ms, FINISHED_POLL_MS);
  await new Promise<void>((resolve) => {
    run.wake = resolve;
    setTimeout(resolve, ms).unref?.();
  });
  run.wake = null;
}

/**
 * While ComfyUI is out of reach the tile says so instead of freezing on its
 * last step; the progress from before comes back with the connection (and the
 * socket's next message replaces it anyway).
 */
function showReconnecting(id: string, run: WorkerRun, on: boolean) {
  const current = jobs.get(id);
  if (!current || current.status === "cancelling" || current.status === "cancelled") return;
  if (on === Boolean(current.progress?.reconnecting)) return;
  let progress;
  if (on) {
    run.progressBefore = current.progress || null;
    progress = {
      value: 0,
      max: 0,
      node: "",
      phase: "Reconnecting…",
      steps: false,
      reconnecting: true,
    };
  } else {
    progress = run.progressBefore || { value: 0, max: 0 };
    run.progressBefore = null;
  }
  jobs.set(id, { ...current, progress });
  updateGalleryJob(id, { progress }, { persist: false });
}

/**
 * Runs a generation on its worker, `body.comfyBackend`.
 * `prepare` may put more into the run's graph before ComfyUI gets it: Smart
 * upscale (upscale/combined-run.ts) returns the graph with its upscale and which save
 * node each upscale belongs to, or `{ skipped }` saying why there is none.
 */
async function runJob(id: string, body: Body, { prepare = null, store }: JobOptions = {}) {
  const worker = body.comfyBackend;
  const placement = workerById(worker);
  if (placement && isRadianceWorker(placement))
    return runRadianceJob(id, body, placement, { store });
  jobBodies.set(id, body);
  const timing: Timing = { timer: null, estimate: generationEstimate(body), warm: false };
  runTimings.set(id, timing);
  refreshQueueEstimates();
  let socket: WebSocket | null = null;
  let submissionStarted = false;
  try {
    let prompt = await customWorkflowGraph(body);
    const upscale = prepare ? await prepare(prompt) : null;
    const embed = upscale?.graph ? upscale : null;
    if (upscale?.graph) prompt = upscale.graph;
    nameSavesForRun(prompt, id);
    const pairs = embed?.pairs || [];
    timing.timer = new RunTimer(prompt, { endNodes: pairs.map((pair) => pair.base) });
    if (embed) {
      // Its upscale is part of the run's time: learned from every SeedVR2 upscale here (domain/upscale-timing.ts).
      const work = upscaleWork({
        width: embed.plan?.estimatedWidth,
        height: embed.plan?.estimatedHeight,
        count: (Number(body.count) || 1) * pairs.length,
      });
      const learn = {
        quality: embed.quality,
        model: embed.plan?.model || "",
        faceDetail: Boolean(embed.faceDetail),
        work,
      };
      timing.upscale = { estimate: upscaleEstimate(learn), learn, startAt: null, endAt: null };
    }
    socket = openProgressSocket(worker, id);
    await waitForSocketOpen(socket);
    sendSocketFeatureFlags(socket);
    // `saved`: Smart upscale's source pictures, by save node, as ComfyUI reported them; `missed`: why their upscale did not finish.
    const run: WorkerRun = {
      worker,
      promptId: null,
      wake: null,
      alive: null,
      pairs,
      saved: new Map(),
      missed: null,
    };
    watchProgress(id, run, socket, prompt);
    if (["cancelling", "cancelled"].includes(jobs.get(id)?.status ?? "")) {
      setTerminalJob(id, { status: "cancelled" });
      updateGalleryJob(id, { status: "cancelled" });
      socket?.close();
      return;
    }
    submissionStarted = true;
    const queued = await comfy(worker, "/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt,
        client_id: id,
        extra_data: {
          preview_method: "auto",
          studio_generation: {
            jobId: id,
            prompt: body.prompt,
            negative: body.negative,
            model: body.model,
            createdAt: body.createdAt,
            width: body.width,
            height: body.height,
            settings: generationSettings(body),
            ...(body.ownerId ? { ownerId: body.ownerId } : {}),
            ...(body.assistant ? { assistant: body.assistant } : {}),
            ...(body.originalPrompt ? { originalPrompt: body.originalPrompt } : {}),
            ...(body.writing ? { writing: body.writing } : {}),
            ...(body.chat ? { chat: body.chat } : {}),
            ...(body.resultSet ? { resultSet: body.resultSet } : {}),
            ...(body.dream ? { dream: body.dream } : {}),
          },
        },
      }),
    });
    if (!queued?.prompt_id)
      throw new Error("The worker did not acknowledge the generation with a prompt ID.");
    run.promptId = queued.prompt_id;
    jobs.set(id, {
      ...jobs.get(id),
      status: ["cancelling", "cancelled"].includes(jobs.get(id)?.status ?? "")
        ? "cancelling"
        : "running",
      promptId: queued.prompt_id,
    });
    const tracker = promptTracker(queued.prompt_id, { request: comfyOn(worker) });
    run.alive = tracker.alive;
    /**
     * Into the gallery: each picture with its upscale riding on it.
     * `missed` is set when the upscale stopped or failed after the pictures were
     * saved; they are kept at their generated size, their upscale record saying why.
     */
    const deliver = async (results: RunResult[], missed: Missed | null = null) => {
      if (results.some(({ upscale }) => upscale)) noteWorkerUpscale(worker);
      // ComfyUI as a worker: the pictures move into Studio media before anything shows them.
      const moved = await ingestRunResults(worker, results, body.ownerId || "");
      results = moved.results;
      const comfyCopies = moved.comfyFiles;
      const upscaled = (result: RunResult) =>
        result.upscale && !missed ? runUpscaleState(embed, result.upscale) : null;
      const missedState = (result: RunResult) =>
        result.paired && (missed || !result.upscale)
          ? missedUpscaleState(embed, missed || { error: "The upscale ended without an image." })
          : null;
      const outputs = results.map((result) => result.output);
      const skipped = upscale?.skipped
        ? { status: "failed", quality: upscale.quality, progress: null, error: upscale.skipped }
        : null;
      // Every upscale it made teaches the next estimate.
      const clock = timing.upscale;
      if (clock?.startAt && !missed && results.some((result) => result.upscale)) {
        recordUpscale({
          ...clock.learn,
          ms: (clock.endAt ?? Date.now()) - clock.startAt,
          predicted: clock.estimate,
        });
      }
      // Before the gallery shows them, so no browser reads a file mid-write.
      await writeCivitaiParameters(
        [...outputs, ...results.map((result) => result.upscale).filter(Boolean)],
        body,
      );
      // Thumbnails now, from the final files, rather than on first view.
      warmNewOutputs([...outputs, ...results.map((result) => result.upscale).filter(Boolean)]);
      const withUpscales = results.map((result) => {
        const done = upscaled(result);
        if (done) return { ...result.output, upscale: done, upscaleActive: true };
        const state = missedState(result) || skipped;
        return state ? { ...result.output, upscale: state } : result.output;
      });
      const completed = await replaceGalleryJob(id, withUpscales, body, jobs);
      markWorkflowUsed(body.profileId || body.model || body.workflow || "");
      setTerminalJob(id, { status: "done", outputs: completed });
      // The gallery has Studio's copies now: ComfyUI keeps no outputs, run-only inputs or history of the run.
      // Only once the gallery is on disk, so a crash here can never leave a run with neither copy.
      noteIngested([id]);
      await removeComfyFiles(worker, [...comfyCopies, ...temporaryInputFiles(body)]);
      if (comfyCopies.length)
        await forgetComfyRun(worker, { promptIds: [queued.prompt_id] }).catch(() => false);
      socket?.close();
    };
    // The pictures Smart upscale was working on, from what ComfyUI said as each was saved.
    const savedResults = () =>
      pairs.flatMap((pair) => {
        const output = run.saved.get(pair.base);
        return output ? pairRunOutputs(worker, { [pair.base]: output }, [pair]) : [];
      });
    let cancelSent = false;
    while (true) {
      if (run.missed && run.saved.size) {
        await deliver(savedResults(), run.missed);
        return;
      }
      if (jobs.get(id)?.status === "cancelling" || jobs.get(id)?.status === "cancelled") {
        // A cancel acknowledgement does not prove execution stopped. Track the own prompt to its end.
        if (!cancelSent)
          await cancelPrompt(queued.prompt_id, comfyOn(worker))
            .then(() => {
              cancelSent = true;
            })
            .catch(() => null);
      }
      // The socket already recorded the failure; history would only add an empty result.
      if (jobs.get(id)?.status === "failed") {
        socket?.close();
        return;
      }
      const checked: {
        state: string;
        delayMs?: number;
        reconnected?: boolean;
        entry?: HistoryEntry;
      } = await tracker
        .check({
          verify: ["cancelling", "cancelled"].includes(jobs.get(id)?.status ?? ""),
        })
        .catch((error) => {
          if (["cancelling", "cancelled"].includes(jobs.get(id)?.status ?? "")) {
            if (error.lostConnection) return { state: "reconnecting", delayMs: 5000 };
            if (error.droppedRun) return { state: "cancelled" };
          }
          throw error;
        });
      if (checked.state === "cancelled") {
        if (run.saved.size) await deliver(savedResults(), { cancelled: true });
        else {
          updateGalleryJob(id, { status: "cancelled" });
          setTerminalJob(id, { status: "cancelled" });
          socket?.close();
        }
        return;
      }
      if (checked.state === "reconnecting") {
        showReconnecting(id, run, true);
        await pause(run, checked.delayMs!);
        continue;
      }
      if (checked.reconnected) {
        showReconnecting(id, run, false);
        // A socket that dropped with the connection gets a fresh one, so progress and previews come back.
        if (
          !socket ||
          socket.readyState === WebSocket.CLOSING ||
          socket.readyState === WebSocket.CLOSED
        ) {
          socket = openProgressSocket(worker, id);
          await waitForSocketOpen(socket);
          sendSocketFeatureFlags(socket);
          watchProgress(id, run, socket, prompt);
        }
      }
      const entry = checked.state === "done" ? checked.entry : null;
      if (entry && ["cancelling", "cancelled"].includes(jobs.get(id)?.status ?? "")) {
        const results = pairRunOutputs(worker, entry.outputs, pairs);
        if (results.length) await deliver(results, { cancelled: true });
        else {
          updateGalleryJob(id, { status: "cancelled" });
          setTerminalJob(id, { status: "cancelled" });
          socket?.close();
        }
        return;
      }
      // Stopped or failed after its pictures were saved (and the socket missed it): keep them.
      if (entry?.status?.status_str === "error" && pairs.length) {
        const results = pairRunOutputs(worker, entry.outputs, pairs).filter(
          (result) => result.paired,
        );
        if (results.length) {
          const messages = entry.status.messages || [];
          const interrupted = messages.some(([type]) => type === "execution_interrupted");
          const failed = messages.find(([type]) => type === "execution_error")?.[1] || {};
          await deliver(
            results,
            interrupted
              ? { cancelled: true }
              : { error: normalizeComfyError(failed.exception_message || "") },
          );
          return;
        }
      }
      // A run that failed while the socket was down still says why in its history.
      if (entry?.status?.status_str === "error") {
        const failed =
          (entry.status.messages || []).find(([type]) => type === "execution_error")?.[1] || {};
        throw Object.assign(new Error(failed.exception_message || "ComfyUI execution failed"), {
          comfyFailure: failed,
        });
      }
      if (entry) {
        recordTiming(id, body, timing);
        const results = pairRunOutputs(worker, entry.outputs, pairs);
        // Replacing the placeholder with nothing would delete the tile; keep it as a failure that says why.
        if (!results.length) {
          throw Object.assign(new Error("ComfyUI finished the run but saved no image."), {
            noOutput: true,
          });
        }
        await deliver(results);
        return;
      }
      await pause(run, 1600);
    }
  } catch (caught) {
    const error = caught as WorkerError;
    if (
      submissionStarted &&
      ["cancelling", "cancelled"].includes(jobs.get(id)?.status ?? "") &&
      !error.comfyFailure &&
      !error.noOutput &&
      !(error.status !== undefined && error.status >= 400 && error.status < 500)
    ) {
      // A lost acknowledgement is not a stopped provider. Recovery follows only this recorded job.
      jobs.set(id, {
        ...jobs.get(id),
        status: "cancelling",
        recovered: true,
        terminalAt: undefined,
        error: "Checking the recorded generation before confirming cancellation.",
      });
      updateGalleryJob(id, { status: "pending" });
      socket?.close();
      return;
    }
    // The socket may already have recorded the richer failure for this job.
    const known = jobs.get(id)?.failure;
    // ComfyUI's own words stay in the detail (a missing module's name, say); the plain version leads.
    const raw = error.raw || error.message;
    const friendly = normalizeComfyError(raw);
    const from = error.comfyFailure || {};
    const failure =
      known ||
      (error.noOutput ? describeFailure({ message: error.message, noOutput: true }) : null) ||
      describeFailure({
        message: raw,
        friendly: friendly !== raw ? friendly : "",
        nodeType: from.node_type,
        nodeId: from.node_id,
        exceptionType: from.exception_type,
        traceback: from.traceback,
      });
    setTerminalJob(id, { status: "failed", error: failure.summary, failure });
    updateGalleryJob(id, { status: "failed", filename: failure.title, failure });
    socket?.close();
  } finally {
    // The progress socket can report an error a moment after this loop ends.
    setTimeout(() => jobBodies.delete(id), 60_000).unref?.();
    runTimings.delete(id);
    refreshQueueEstimates();
  }
}

/**
 * A finished run's timing: learned from, and kept on
 * the job so its images say how long they took and whether steps were far
 * slower than usual. A run whose end the socket missed is not learned from,
 * since its tail would be off by a poll.
 */
function recordTiming(id: string, body: Body, timing: Timing) {
  const timer = timing.timer;
  const result = timer?.result();
  if (!timer || !result) return;
  recordGeneration({ body, result, predicted: timing.estimate, warm: timing.warm });
  const slow = slowSteps(result, timing.estimate);
  // Upscale runs in the same ComfyUI prompt after the picture is saved, so it is outside Active: kept on its own.
  const up = timing.upscale;
  const upscaleMs =
    up?.startAt && up?.endAt && up.endAt > up.startAt ? Math.round(up.endAt - up.startAt) : 0;
  jobs.set(id, {
    ...jobs.get(id),
    timing: {
      ...completedTiming(timer, body.startedAt, result),
      ...(upscaleMs ? { upscaleMs } : {}),
      ...(slow ? { slow: true } : {}),
    },
  });
}

export { runJob };
