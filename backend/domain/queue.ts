import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

import { type DreamInputs, type DreamResultSet, dreamTimingSettings } from "../../shared/dream.ts";
import { activeLora } from "../../shared/profiles.ts";
import {
  type GenerationInput,
  type PromptWriting,
  type QueueMedia,
  type QueueStatus,
  pausedReason,
  pendingStatuses,
  terminalStatuses,
} from "../../shared/queue.ts";
import { maxImageCount } from "../../shared/resolution.ts";
import { promptWords } from "../../shared/titles.ts";
import { logEvent, logWarning } from "../runtime/crash-log.ts";
import { tracked } from "../runtime/event-loop.ts";
import { logFailure } from "./log-failure.ts";
import {
  DreamCeilingError,
  type OwnedJob,
  type QueuedCopy,
  Store,
  queuePriority,
} from "./store.ts";

export interface JobObservation {
  status: QueueStatus;
  /** A lost synchronous request whose worker has confirmed it is idle. */
  restartInterrupted?: { seed?: string };
  reason?: string;
  /** A failure a retry won't change: the request was refused, or a part it needs is missing. */
  permanent?: true;
  /** A residency check failed before contacting the generation endpoint. */
  deferredBeforeSubmission?: true;
  /** A cloud refusal for quota or moderation, which a local model may run instead (`fallBack`). */
  fallBack?: true;
  providerJobId?: string;
  backend?: string;
  progress?: Record<string, unknown>;
  items?: QueueMedia[];
  outputs?: QueueMedia[];
}

/** Why a job was cancelled without its worker's confirmation: the worker could not be running it. */
export const unreachableCancelReason =
  "Cancelled. Its worker wasn't reachable, so nothing was left running there.";

/**
 * A save failure meaning the outputs are gone from the provider for good (`saveOutputs` throws it):
 * the job fails after `goneSaveTries` of them rather than retrying forever.
 */
export const goneOutputs = (message: string) => Object.assign(new Error(message), { gone: true });
const goneSaveTries = 3;

/** A saved job completes unless saving failed it (an Extend that couldn't be joined onto its video). */
const savedStatus = (saved: JobObservation | void) =>
  saved?.status === "failed" ? ("failed" as const) : ("completed" as const);

/** Split only the counts the selected provider can't make in one run. */
export function splitImageRuns(
  input: GenerationInput,
  batchSize = maxImageCount,
): GenerationInput[] {
  const count = Math.min(maxImageCount, Math.max(1, Math.round(Number(input.count) || 1)));
  if (count <= batchSize) return [input];
  const seed = Number(input.seed);
  return Array.from({ length: Math.ceil(count / batchSize) }, (_, index) => ({
    ...input,
    count: Math.min(batchSize, count - index * batchSize),
    seed:
      (input.seed === 0 || input.seed) && Number.isFinite(seed)
        ? String(seed + index * batchSize)
        : "",
  }));
}

export interface QueueAdapter {
  submit(job: OwnedJob, residentModel?: string): Promise<JobObservation>;
  observe(job: OwnedJob): Promise<JobObservation | undefined>;
  /** Asks the provider to stop the job; a returned `cancelled` means it cannot be running there. */
  cancel(job: OwnedJob): Promise<JobObservation | void>;
  saveOutputs(job: OwnedJob): Promise<JobObservation | void>;
  eligible?(job: OwnedJob, residentOnly?: boolean): Promise<string | undefined>;
  dreamResidentModel?(job: OwnedJob): Promise<string | undefined> | undefined;
  dreamIdleWait?(job: OwnedJob): string | undefined;
  dreamImageSwitchMinutes?(): number;
  /** Releases readiness resources when work arrives while admission is in flight. */
  releaseAdmission?(job: OwnedJob): void;
  settled?(job: OwnedJob): Promise<void>;
  imageBatchSize?(input: GenerationInput): number | undefined;
  /** Other resources that could run this queued job now, best first (an idle worker takes it). */
  alternatives?(job: OwnedJob): string[];
  /** How many jobs a resource runs at once; one unless it says more (a worker's `slots`). */
  slots?(resource: string): number;
  /** Why a job must wait despite a free slot beside accepted work on its resource. */
  slotWait?(job: OwnedJob, running: OwnedJob[]): Promise<string | undefined>;
  /** The local input and resource a refused cloud job continues on, if one can run it. */
  fallBack?(job: OwnedJob): Promise<Pick<OwnedJob, "input" | "resource"> | undefined>;
}

/** One adapter that hands each job to the adapter `pick` chooses for it. */
export function routeAdapters(pick: (job: OwnedJob) => QueueAdapter): QueueAdapter {
  return {
    submit: (job, residentModel) => pick(job).submit(job, residentModel),
    observe: (job) => pick(job).observe(job),
    cancel: (job) => pick(job).cancel(job),
    saveOutputs: (job) => pick(job).saveOutputs(job),
    eligible: (job, residentOnly) =>
      pick(job).eligible?.(job, residentOnly) || Promise.resolve(undefined),
    settled: (job) => pick(job).settled?.(job) || Promise.resolve(),
  };
}

/** What the writing stage streams into the item's progress while the prompt is written. */
interface WritingProgress {
  thinking: string;
  prompt: string;
}
/**
 * The writing stage's outcome: the prompt with its thinking and model; `why` is Dream's note on it
 * and `title` the result's title, when the writer gave one (domain/titles.ts titles the rest).
 */
export interface WrittenPrompt {
  prompt: string;
  thinking: string;
  model: string;
  why?: string;
  brief?: string;
  title?: string;
  motifs?: string[];
  /** The LoRAs the job loads instead, where writing left some out. */
  loras?: GenerationInput["loras"];
  /** What fed a Dream idea, added to what admission recorded (`DreamOrigin`). */
  inputs?: DreamInputs;
}
/**
 * Writes a job's prompt (`input.writing`), passing the text model's thinking and reply pieces on
 * as they stream (`onThinking`, `onDelta`); throws with the reason.
 */
export type PromptWriter = (
  job: OwnedJob,
  context: {
    signal: AbortSignal;
    onThinking(piece: string): void;
    onDelta(piece: string): void;
  },
) => Promise<WrittenPrompt>;

const started = (job: OwnedJob) => !pendingStatuses.has(job.status) && job.status !== "cancelled";
const progressMs = 250;
const maxWrites = 2;
const writeWaitReason = "Waiting for another prompt to be written.";

/** The job once its prompt is written: the prompt runs, its record keeps the thinking, and it queues. */
export function writtenJob(job: OwnedJob, written: WrittenPrompt): OwnedJob {
  const set = job.input.resultSet as DreamResultSet | undefined;
  const setTitle =
    job.dream?.projectId && set?.source === "dream" && job.id === `${set.id}-0`
      ? (written.title || promptWords(written.prompt)).slice(0, 80)
      : "";
  return {
    ...job,
    status: "queued",
    reason: "",
    progress: undefined,
    input: {
      ...job.input,
      prompt: written.prompt,
      ...(written.loras ? { loras: written.loras } : {}),
      ...(setTitle && { resultSet: { ...set, title: setTitle } }),
      writing: {
        ...(job.input.writing as PromptWriting),
        prompt: written.prompt,
        model: written.model,
        ...(written.thinking ? { thinking: written.thinking } : {}),
        ...(written.title ? { title: written.title } : {}),
      },
    },
    ...(job.dream
      ? {
          dream: {
            ...job.dream,
            prompt: written.prompt,
            ...(written.why ? { why: written.why } : {}),
            ...(written.brief ? { brief: written.brief } : {}),
            ...(written.motifs ? { motifs: written.motifs } : {}),
            ...(written.inputs ? { inputs: { ...job.dream.inputs, ...written.inputs } } : {}),
          },
        }
      : {}),
  };
}
/** The model a job's input loads on its resource; empty when it names none. */
export const modelOf = (input: GenerationInput) => String(input.profileId || input.model || "");

/**
 * A resource's load: whether its slots are all taken (`current`, the last started job's id), how
 * many jobs wait for it and the model it last ran.
 */
interface ResourceLoad {
  busy: boolean;
  current?: string;
  queued: number;
  model: string;
}
/** What a job loads on its resource: the model and its enabled LoRAs at their strengths. */
const loadKey = ({ input }: Pick<OwnedJob, "input">) =>
  JSON.stringify([
    modelOf(input),
    (Array.isArray(input.loras) ? input.loras : [])
      .filter(activeLora)
      .map((lora) => `${lora.name}@${lora.strength ?? ""}`)
      .sort(),
  ]);
/**
 * What a job would load beside what `warm` jobs hold: 0 when one has its model and LoRAs, 1 its
 * model alone (a LoRA change, not a model load), 2 neither.
 */
const loadCost = (job: OwnedJob, warm: OwnedJob[]) => {
  if (warm.some((other) => loadKey(other) === loadKey(job))) return 0;
  const model = modelOf(job.input);
  return model && warm.some((other) => modelOf(other.input) === model) ? 1 : 2;
};
const reuseBypassLimit = 3;
const tier = (job: Pick<OwnedJob, "priority">) => job.priority ?? queuePriority.manual;
/** Images precede videos, with Studio, MCP and Dream in that order within each kind. */
export const mediaRank = (job: Pick<OwnedJob, "input" | "priority">) =>
  tier(job) + (job.input.kind === "video" ? queuePriority.dream + 1 : 0);
/** A local video job: on a worker, not a cloud provider. */
const localVideo = (job: OwnedJob) =>
  job.resource.startsWith("worker:") && job.input.kind === "video";
const videoWaitReason = "Waiting for another video to finish.";
const videoModelReason = "Waiting for the running video to finish before loading another model.";
const dreamVideoModelIdleMinutes = 2;
const stalledStopReason = (minutes: number) =>
  `No progress for ${minutes} min. Waiting for confirmation that the generation stopped.`;
/** When to request a stop: 10 minutes for a local image, 30 for longer runs and recovery. */
const stallMinutes = (job: OwnedJob) =>
  job.input.kind !== "video" &&
  job.resource.startsWith("worker:") &&
  job.status === "running" &&
  !job.cancelRequested
    ? 10
    : 30;

/** Only this database's recorded IDs reach the provider adapter. Recoverable work keeps its run. */
export class GenerationQueue {
  private observing = new Map<string, OwnedJob>();
  private scheduling = new Set<string>();
  private checkingEligibility = new Set<string>();
  /**
   * Jobs whose submission is in flight. They are not observed until it returns: the provider has
   * no record of them yet, and recovering one then would stand in for the run it is starting.
   */
  private submitting = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  private acceptedIds = new Set<string>();
  /** Saves of each job that found its outputs gone. */
  private goneSaves = new Map<string, number>();
  /**
   * The job last started or finished on each resource: what its worker has loaded. Forgotten when
   * the worker stops, restarts or goes offline (`unload`).
   */
  private loaded = new Map<string, OwnedJob>();
  private observedProfiles = new Map<string, Set<string>>();
  private modelIdleSince?: number;
  /** Jobs whose prompt is being written, to abort on cancel or stop. */
  private writing = new Map<string, AbortController>();
  private positions = new Map<string, { position: number; moveGroup: string }>();
  /** Each running job's last progress and when it changed, to find a stalled run. */
  private progressSeen = new Map<string, { key: string; at: number }>();
  /** The clock stalls are measured by (tests move it). */
  now = () => Date.now();
  private stopped = false;
  private readonly tickFailed = logFailure("The queue");
  readonly store: Store;
  readonly adapter: QueueAdapter;
  readonly writer?: PromptWriter;

  constructor(store: Store, adapter: QueueAdapter, writer?: PromptWriter) {
    this.store = store;
    this.adapter = adapter;
    this.writer = writer;
    this.modelIdleSince = store.lastForegroundEnd();
    for (const job of store.openJobs()) {
      if (started(job) || job.providerJobId) this.acceptedIds.add(job.id);
    }
  }

  /** Each resource's load, for routing new work (comfy/backends.ts routeJob). */
  loads(): Map<string, ResourceLoad> {
    const loads = new Map<string, ResourceLoad>();
    const at = (resource: string) => {
      if (!loads.has(resource))
        loads.set(resource, {
          busy: this.scheduling.has(resource),
          queued: 0,
          model: modelOf(this.loaded.get(resource)?.input ?? {}),
        });
      return loads.get(resource)!;
    };
    for (const resource of this.loaded.keys()) at(resource);
    const running = new Map<string, number>();
    for (const job of this.store.openJobs()) {
      // A started job a restart recovered isn't accepted in this process yet, but still runs.
      if (this.acceptedIds.has(job.id) || started(job)) {
        running.set(job.resource, (running.get(job.resource) ?? 0) + 1);
        if (running.get(job.resource)! >= this.slots(job.resource))
          Object.assign(at(job.resource), { busy: true, current: job.id });
        else at(job.resource);
      } else at(job.resource).queued += 1;
    }
    return loads;
  }

  private slots(resource: string) {
    return this.adapter.slots?.(resource) ?? 1;
  }

  /** Forgets what a resource has loaded: its worker stopped, restarted or went offline. */
  unload(resource: string) {
    this.loaded.delete(resource);
    this.observedProfiles.delete(resource);
  }

  private noteCompleted(job: OwnedJob) {
    this.loaded.set(job.resource, job);
    if (
      job.status !== "completed" ||
      !job.input.profileId ||
      !job.resource.startsWith("worker:") ||
      (Array.isArray(job.input.loras) && job.input.loras.some(activeLora))
    )
      return;
    let profiles = this.observedProfiles.get(job.resource);
    if (!profiles) this.observedProfiles.set(job.resource, (profiles = new Set()));
    profiles.add(JSON.stringify([job.input.profileBackend, loadKey(job)]));
  }

  /** Identity of the setup Studio sent, before the provider independently confirms residency. */
  usedProfile(input: GenerationInput, resource: string) {
    const loaded = this.loaded.get(resource);
    return Boolean(
      input.profileId &&
      ((loaded?.status === "completed" &&
        loaded.input.profileBackend === input.profileBackend &&
        loadKey(loaded) === loadKey({ input })) ||
        this.observedProfiles
          .get(resource)
          ?.has(JSON.stringify([input.profileBackend, loadKey({ input })]))),
    );
  }

  private updateModelIdle(jobs: Iterable<OwnedJob>) {
    const held = this.store.queueHold();
    for (const job of jobs) {
      if (terminalStatuses.has(job.status) || tier(job) === queuePriority.dream) continue;
      const accepted = this.acceptedIds.has(job.id) || started(job);
      if (!accepted && (held(job) || job.input.kind === "video")) continue;
      this.modelIdleSince = undefined;
      return;
    }
    this.modelIdleSince ??= this.now();
  }

  dreamModelWait(job: OwnedJob) {
    if (tier(job) !== queuePriority.dream || !job.resource.startsWith("worker:")) return;
    const model = modelOf(job.input);
    if (!model) return;
    const video = localVideo(job);
    const loaded = this.loaded.get(job.resource);
    if (
      loaded &&
      loaded.input.profileBackend === job.input.profileBackend &&
      (video ? modelOf(loaded.input) === model : loadKey(loaded) === loadKey(job))
    )
      return;
    const minutes = video
      ? dreamVideoModelIdleMinutes
      : (this.adapter.dreamImageSwitchMinutes?.() ??
        dreamTimingSettings.imageSwitchMinutes.defaultValue);
    if (!minutes) return;
    // Each tick measures the idle period (updateModelIdle).
    if (this.modelIdleSince === undefined || this.now() - this.modelIdleSince < minutes * 60_000)
      return `Dream waits for the queue to be idle for ${minutes} ${minutes === 1 ? "minute" : "minutes"} before ${video ? "loading another model" : "changing the model or LoRAs"}.`;
  }

  isWriting(id: string) {
    return this.writing.has(id);
  }

  queuePosition(id: string) {
    return this.positions.get(id)?.position;
  }

  queueMoveGroup(id: string) {
    if (!this.checkingEligibility.has(id) && !this.isWriting(id))
      return this.positions.get(id)?.moveGroup;
  }

  start() {
    this.stopped = false;
    if (!this.timer) {
      this.timer = setInterval(() => void tracked("Queue", () => this.tick()), 1000);
      this.timer.unref();
      void this.restoreLoaded().then(() => this.tick());
    }
  }

  /**
   * Each resource's last started job, read one resource at a time between turns of the event loop:
   * the whole queue's records are too many to read in one go as Studio starts.
   */
  async restoreLoaded() {
    for (const resource of this.store.jobResources()) {
      const job = this.store.loadedJob(resource);
      if (job && !this.loaded.has(resource)) this.loaded.set(resource, job);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /**
   * Starts nothing more. Runs in flight aren't awaited: a started generation carries on in its
   * worker and job recovery saves it after a restart, and an interrupted prompt stays in its
   * writing stage and is written afresh.
   */
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const controller of this.writing.values()) controller.abort();
  }

  async waitForSubmissions(deadline: number) {
    while (this.submitting.size && Date.now() < deadline) await delay(25);
    // Provider submission schedules the accepted run before returning to the queue.
    await delay(0);
  }

  /**
   * The writing stage: the prompt assistant writes the job's prompt, its streamed thinking and
   * prompt gathered into `progress`; the written prompt then becomes the input and the job queues on its
   * resource. A failure fails the job with the reason, unless the writer marks it `discard`: then
   * the job ends cancelled, as no generation failed; a cancellation aborts the writing.
   */
  private write(initial: OwnedJob) {
    const controller = new AbortController();
    this.writing.set(initial.id, controller);
    if (initial.reason) this.store.save({ ...initial, reason: "" });
    const current = () => {
      const latest = this.store.job(initial.ownerId, initial.id);
      return latest?.status === "writing" && !controller.signal.aborted ? latest : undefined;
    };
    const shown: WritingProgress = { thinking: "", prompt: "" };
    let saved = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      pending = undefined;
      saved = Date.now();
      const latest = current();
      if (latest) this.store.save({ ...latest, progress: { ...shown } });
    };
    const stream = (key: keyof WritingProgress) => (piece: string) => {
      shown[key] += piece;
      pending ??= setTimeout(flush, Math.max(0, saved + progressMs - Date.now()));
    };
    void (async () => {
      try {
        if (!this.writer) throw new Error("The prompt assistant is not configured.");
        const written = await this.writer(initial, {
          signal: controller.signal,
          onThinking: stream("thinking"),
          onDelta: stream("prompt"),
        });
        clearTimeout(pending);
        const latest = current();
        if (!latest) return;
        this.store.save(writtenJob(latest, written));
      } catch (error) {
        clearTimeout(pending);
        const latest = current();
        if (!latest) return;
        const discard = (error as { discard?: true }).discard;
        if (discard)
          logEvent("Writing set a job aside", {
            job: latest.id,
            owner: latest.ownerId,
            reason: (error as Error).message,
          });
        const ended = this.store.save({
          ...latest,
          status: discard ? "cancelled" : "failed",
          progress: undefined,
          reason: `Writing the prompt failed: ${(error as Error).message}`,
          ...((error as { permanent?: true }).permanent && { permanent: true }),
        });
        await this.adapter.settled?.(ended);
      } finally {
        this.writing.delete(initial.id);
        // The written job queues for its worker, and the freed slot starts the next write.
        void this.tick();
      }
    })().catch(() => undefined);
  }

  /** One scheduling pass; a failure is logged, never thrown, so callers can start one freely. */
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return this.run().catch(this.tickFailed);
  }

  private async run() {
    const held = this.store.queueHold();
    const jobs = new Map(this.store.openJobs().map((job) => [job.id, job]));
    this.updateModelIdle(jobs.values());
    const save = (job: OwnedJob) => {
      const saved = this.store.save(job);
      jobs.set(saved.id, saved);
      return saved;
    };
    for (const job of jobs.values()) {
      if (!pendingStatuses.has(job.status) || this.acceptedIds.has(job.id)) continue;
      // A prompt already being written finishes; its job then waits as Paused.
      if (held(job) && job.reason !== pausedReason && !this.writing.has(job.id))
        save({
          ...job,
          status: job.status === "waiting" ? "queued" : job.status,
          reason: pausedReason,
        });
      else if (!held(job) && job.reason === pausedReason) save({ ...job, reason: "" });
    }
    // The shared text model writes at most maxWrites prompts at once, in priority and media order.
    const unwritten = [...jobs.values()]
      .filter((job) => job.status === "writing" && !this.writing.has(job.id) && !held(job))
      .sort((a, b) => mediaRank(a) - mediaRank(b));
    for (const job of unwritten) {
      const delay = this.dreamDelay(job);
      const resident = delay && (await this.adapter.dreamResidentModel?.(job));
      const latest = this.store.job(job.ownerId, job.id);
      if (this.stopped) return;
      if (
        !latest ||
        latest.status !== "writing" ||
        this.store.queueHold()(latest) ||
        this.isWriting(job.id)
      )
        continue;
      if (
        (!delay ||
          (resident && !this.store.hasOpenOwnWork(!localVideo(job), job.input.kind !== "video"))) &&
        this.writing.size < maxWrites
      )
        this.write(latest);
      else {
        const reason = delay || writeWaitReason;
        if (latest.reason !== reason) save({ ...latest, reason });
      }
    }
    const observations = [...jobs.values()]
      .filter(
        (job) =>
          !terminalStatuses.has(job.status) &&
          this.acceptedIds.has(job.id) &&
          !this.observing.has(job.id) &&
          !this.submitting.has(job.id),
      )
      .map((job) => this.observe(job));
    await Promise.all([this.admit(), ...observations]);
  }

  private dreamDelay(job: OwnedJob) {
    return job.priority === queuePriority.dream ? this.adapter.dreamIdleWait?.(job) : undefined;
  }

  private async observe(initial: OwnedJob) {
    const saveObservation = (latest: OwnedJob, observation: Partial<OwnedJob>) => {
      const changed = Object.entries(observation).some(
        ([key, value]) => !isDeepStrictEqual(latest[key as keyof OwnedJob], value),
      );
      return changed ? this.store.save({ ...latest, ...observation }) : latest;
    };
    this.observing.set(initial.id, initial);
    let job = initial;
    try {
      const observed = await this.adapter.observe(job);
      if (!observed) {
        const latest = this.store.job(job.ownerId, job.id)!;
        if (terminalStatuses.has(latest.status)) return;
        job = saveObservation(latest, {
          reason: "Recovering the recorded generation; it will not be submitted again.",
        });
        if (this.stalled(job)) await this.stopStalled(job);
        return;
      }
      const latest = this.store.job(job.ownerId, job.id)!;
      if (terminalStatuses.has(latest.status)) return;
      if (observed.restartInterrupted) {
        if (latest.cancelRequested || latest.stallTimeout || latest.retried) {
          await this.finishStopped({
            ...latest,
            status: latest.cancelRequested ? "cancelled" : "failed",
            reason: latest.cancelRequested
              ? "Cancelled."
              : observed.reason || "Interrupted by restart.",
            progress: undefined,
          });
        } else {
          const { seed } = observed.restartInterrupted;
          const retry = this.store.save({
            ...latest,
            status: "queued",
            reason: "Resuming an interrupted generation.",
            retried: true,
            providerJobId: undefined,
            admittedAt: undefined,
            progress: undefined,
            ...(seed !== undefined && { input: { ...latest.input, seed } }),
          });
          this.acceptedIds.delete(retry.id);
          this.progressSeen.delete(retry.id);
          this.adapter.releaseAdmission?.(retry);
          logEvent("Requeued a generation interrupted before saving", { job: retry.id });
        }
        return;
      }
      const observation = {
        ...observed,
        reason:
          observed.reason ||
          (latest.stallTimeout && !terminalStatuses.has(observed.status)
            ? stalledStopReason(latest.stallTimeout)
            : ""),
      };
      job = { ...latest, ...observation };
      if (observed.status === "completed") {
        job = this.store.save(this.saving(job));
        let saved;
        try {
          saved = await this.adapter.saveOutputs(job);
        } catch (error) {
          await this.saveFailed(job, error as Error & { gone?: boolean });
          return;
        }
        this.goneSaves.delete(job.id);
        // A cancellation that raced saving cannot discard already saved results.
        const completed = this.store.save({
          ...job,
          ...saved,
          status: savedStatus(saved),
          stallTimeout: undefined,
        });
        this.noteCompleted(completed);
        await this.adapter.settled?.(completed);
      } else if (terminalStatuses.has(job.status)) {
        if (observed.fallBack && (await this.continueLocally(job))) return;
        await this.finishStopped(job);
      } else {
        job = saveObservation(latest, observation);
        if (this.stalled(job)) await this.stopStalled(job);
      }
    } catch (error) {
      const latest = this.store.job(job.ownerId, job.id)!;
      if (terminalStatuses.has(latest.status)) return;
      job = saveObservation(latest, {
        reason: `Waiting for the recorded generation: ${(error as Error).message}`,
      });
      if (this.stalled(job)) await this.stopStalled(job);
    } finally {
      this.observing.delete(initial.id);
      const latest = this.store.job(initial.ownerId, initial.id);
      if (latest && (terminalStatuses.has(latest.status) || !this.acceptedIds.has(initial.id)))
        await this.admit();
    }
  }

  private async admit() {
    if (this.stopped) return;
    const held = this.store.queueHold();
    const wait = (job: OwnedJob, reason: string) => {
      if (job.status !== "waiting" || job.reason !== reason)
        this.store.save({ ...job, status: "waiting", reason });
    };
    const { jobs: all, startedSets, finishedBatches } = this.store.schedulable(reuseBypassLimit);
    this.updateModelIdle(all);
    const running = new Map<string, OwnedJob[]>();
    for (const job of all)
      if (!terminalStatuses.has(job.status) && this.acceptedIds.has(job.id))
        running.set(job.resource, [...(running.get(job.resource) ?? []), job]);
    // A terminal observation still holds its slot until provider cleanup finishes.
    for (const job of this.observing.values()) {
      const active = running.get(job.resource) ?? [];
      if (this.acceptedIds.has(job.id) && !active.some((entry) => entry.id === job.id))
        running.set(job.resource, [...active, job]);
    }
    const free = (resource: string) => this.slots(resource) - (running.get(resource)?.length ?? 0);
    // Resources whose every slot runs a job; the rest take work.
    const occupied = new Set([...running.keys()].filter((resource) => free(resource) <= 0));
    const isStarted = (job: OwnedJob) =>
      this.acceptedIds.has(job.id) ||
      Boolean(job.providerJobId) ||
      started(job) ||
      (job.status === "cancelled" && job.admittedAt !== undefined);
    // A started set goes ahead of other waiting jobs of the same priority and media kind.
    for (const job of all) if (job.queueSet && isStarted(job)) startedSets.add(job.queueSet);
    const rank = (job: OwnedJob) =>
      mediaRank(job) - (job.queueSet && startedSets.has(job.queueSet) ? 0.25 : 0);
    this.rebalance(all, occupied, rank, held, finishedBatches);
    const waitingNow = (item: OwnedJob, isHeld = held) =>
      ["queued", "waiting"].includes(item.status) && !isStarted(item) && !isHeld(item);
    const ownWaiting = all.filter((item) => waitingNow(item) && tier(item) < queuePriority.dream);
    const dreamWaits = (job: OwnedJob, foreground: OwnedJob[]) =>
      tier(job) === queuePriority.dream &&
      (job.input.kind === "video"
        ? foreground.length > 0
        : foreground.some((item) => item.input.kind !== "video" && item.resource !== job.resource));
    const videoResources = new Set(ownWaiting.filter(localVideo).map(({ resource }) => resource));
    const modelWait = (job: OwnedJob) =>
      // A queued video on this worker shouldn't renew the switch grace before a waiting photo.
      job.input.kind !== "video" &&
      this.modelIdleSince !== undefined &&
      videoResources.has(job.resource)
        ? undefined
        : this.dreamModelWait(job);
    const waiting = new Map<string, OwnedJob[]>();
    const heldBack = new Map<string, OwnedJob[]>();
    const writers: OwnedJob[] = [];
    for (const job of all) {
      if (!pendingStatuses.has(job.status) || isStarted(job)) continue;
      if (job.status === "writing") {
        if (!this.isWriting(job.id)) writers.push(job);
      } else {
        const ready = waitingNow(job);
        const behindForeground = dreamWaits(job, ownWaiting);
        if (ready && behindForeground) wait(job, "Waiting for user work to start.");
        const group = ready && !behindForeground ? waiting : heldBack;
        const jobs = group.get(job.resource) ?? [];
        jobs.push(job);
        group.set(job.resource, jobs);
      }
    }
    this.positions.clear();
    const showOrder = (jobs: OwnedJob[], group: (job: OwnedJob) => string, offset = 0) =>
      jobs.forEach((job, index) =>
        this.positions.set(job.id, { position: offset + index + 1, moveGroup: group(job) }),
      );
    showOrder(
      writers.sort((a, b) => Number(held(a)) - Number(held(b)) || mediaRank(a) - mediaRank(b)),
      (job) => JSON.stringify(["writing", held(job), mediaRank(job)]),
    );
    const heldGroup = (job: OwnedJob) => JSON.stringify([job.resource, "held", rank(job)]);
    for (const [resource, jobs] of heldBack)
      if (!waiting.has(resource))
        showOrder(
          jobs.sort((a, b) => rank(a) - rank(b)),
          heldGroup,
        );
    if (!waiting.size) return;
    // At the same rank, jobs reusing what the resource holds go first: the model and LoRAs of a job
    // running there or the last one it ran, then its model alone. A resource with several slots
    // reorders after each start, so its slots share a model rather than load another beside it.
    // Once an older job of a tier has been overtaken reuseBypassLimit times, its rank runs strictly
    // FIFO. Overtakes are counted from the stored jobs (later jobs of the same resource and tier that
    // started), so the bound survives restarts. Started work is never pre-empted.
    const laterStarts = new Map<string, number>();
    const overtaken = new Set<string>();
    for (let index = all.length - 1; index >= 0; index--) {
      const job = all[index];
      if (!waiting.has(job.resource)) continue;
      const key = JSON.stringify([job.resource, tier(job)]);
      const count = laterStarts.get(key) ?? 0;
      if (isStarted(job)) laterStarts.set(key, count + 1);
      else if (count >= reuseBypassLimit) overtaken.add(job.id);
    }
    const loadOrder = (resource: string, jobs: OwnedJob[], fifo: Set<number>) => {
      const loaded = this.loaded.get(resource);
      const warm = [...(running.get(resource) ?? []), ...(loaded ? [loaded] : [])];
      const costs = new Map(
        jobs.map((job) => [job.id, fifo.has(rank(job)) ? 0 : loadCost(job, warm)]),
      );
      jobs.sort((a, b) => rank(a) - rank(b) || costs.get(a.id)! - costs.get(b.id)!);
      return costs;
    };
    await Promise.all(
      [...waiting].map(async ([resource, candidates]) => {
        const fifo = new Set(candidates.filter((job) => overtaken.has(job.id)).map(rank));
        const next = [...candidates];
        let costs = loadOrder(resource, next, fifo);
        const deferred = (heldBack.get(resource) ?? []).sort((a, b) => rank(a) - rank(b));
        const skipped: OwnedJob[] = [];
        const photosWaitingForModel: OwnedJob[] = [];
        const showRemaining = () => {
          showOrder(next, (job) => JSON.stringify([resource, rank(job), costs.get(job.id)]));
          showOrder(
            skipped,
            (job) => JSON.stringify([resource, "skipped", rank(job)]),
            next.length,
          );
          showOrder(deferred, heldGroup, next.length + skipped.length);
        };
        showRemaining();
        if (occupied.has(resource)) {
          for (const job of candidates)
            wait(job, "Waiting for earlier work to finish and save its outputs.");
          return;
        }
        if (this.scheduling.has(resource)) return;
        // Resource groups run independently. A slow cloud request or offline worker cannot hold the scheduler.
        this.scheduling.add(resource);
        let room = free(resource);
        let recheck = false;
        try {
          while (!this.stopped && next.length) {
            let job = next.shift()!;
            // Keep the same video handoff throughout this pass, even if observation finishes
            // the active clip while another candidate awaits eligibility.
            const videos = (running.get(resource) ?? []).filter(localVideo);
            const differentVideoModel =
              videos.length && !videos.some((video) => modelOf(video.input) === modelOf(job.input));
            if (differentVideoModel || (localVideo(job) && videos.length)) {
              const pending = this.store.job(job.ownerId, job.id);
              if (pending && waitingNow(pending)) {
                wait(pending, differentVideoModel ? videoModelReason : videoWaitReason);
                skipped.push(pending);
              }
              continue;
            }
            const idleDelay = this.dreamDelay(job);
            const delay = idleDelay || modelWait(job);
            const residentModel = delay && (await this.adapter.dreamResidentModel?.(job));
            const notReady = !residentModel && delay;
            if (this.stopped) return;
            const current = this.store.job(job.ownerId, job.id);
            if (!current || !waitingNow(current) || this.store.queueHold()(current)) continue;
            job = current;
            if (
              localVideo(job) &&
              tier(job) === queuePriority.dream &&
              photosWaitingForModel.some((photo) => {
                const latest = this.store.job(photo.ownerId, photo.id);
                return latest?.resource === resource && waitingNow(latest, this.store.queueHold());
              })
            ) {
              wait(job, "Waiting for images on this worker before starting a video.");
              skipped.push(job);
              continue;
            }
            if (notReady) {
              wait(job, notReady);
              if (job.input.kind === "image" && !idleDelay) photosWaitingForModel.push(job);
              skipped.push(job);
              continue;
            }
            const active = running.get(resource);
            if (active?.length && this.adapter.slotWait) {
              const reason = await this.adapter.slotWait(job, active);
              if (this.stopped) return;
              if (reason) {
                const latest = this.store.job(job.ownerId, job.id);
                if (latest && waitingNow(latest)) wait(latest, reason);
                break;
              }
              const latest = this.store.job(job.ownerId, job.id);
              if (!latest || !waitingNow(latest) || this.store.queueHold()(latest)) continue;
              job = latest;
            }
            let reason: string | undefined;
            this.checkingEligibility.add(job.id);
            try {
              reason = await this.adapter.eligible?.(job, Boolean(residentModel));
            } catch (error) {
              reason = (error as Error).message;
            } finally {
              this.checkingEligibility.delete(job.id);
            }
            if (this.stopped) {
              this.adapter.releaseAdmission?.(job);
              return;
            }
            const latest = this.store.job(job.ownerId, job.id);
            if (latest?.status === "cancelled") {
              this.positions.delete(job.id);
              await this.adapter.settled?.(latest);
              continue;
            }
            const heldNow = this.store.queueHold();
            if (!latest || latest.resource !== resource || !waitingNow(latest, heldNow)) {
              this.adapter.releaseAdmission?.(job);
              if (latest && heldNow(latest)) deferred.push(latest);
              continue;
            }
            job = latest;
            // One local video runs at a time across workers: two at once on one-GPU workers sharing a
            // node run it out of system memory. A two-GPU worker holds the node alone, so it never
            // meets this. Synchronous from here to "starting", so two workers' passes can't both start.
            const open = this.store.openJobs();
            const foreground = open.filter(
              (item) => tier(item) < queuePriority.dream && waitingNow(item, heldNow),
            );
            if (tier(job) === queuePriority.dream) this.updateModelIdle(open);
            if (
              dreamWaits(job, foreground) ||
              (residentModel &&
                this.store.hasOpenOwnWork(!localVideo(job), job.input.kind !== "video"))
            )
              reason ||= "Waiting for user work to start.";
            if (!residentModel) reason ||= this.dreamDelay(job) || modelWait(job);
            if (
              !reason &&
              localVideo(job) &&
              open.some((other) => this.acceptedIds.has(other.id) && localVideo(other))
            )
              reason = videoWaitReason;
            if (reason) {
              this.adapter.releaseAdmission?.(job);
              wait(job, reason);
              skipped.push(job);
              continue;
            }
            // Readiness can wait on a worker start. Replan if higher-ranked work appeared on
            // this resource, leaving the jobs already checked and deferred in this pass alone.
            const skippedIds = new Set(skipped.map(({ id }) => id));
            if (
              open.some(
                (item) =>
                  item.resource === resource &&
                  rank(item) < rank(job) &&
                  !skippedIds.has(item.id) &&
                  waitingNow(item, heldNow) &&
                  !dreamWaits(item, foreground),
              )
            ) {
              this.adapter.releaseAdmission?.(job);
              recheck = true;
              break;
            }
            job = this.store.save({
              ...job,
              status: "starting",
              reason: "",
              admittedAt: this.now(),
            });
            // Persist starting before crossing the provider boundary so recovery can check it.
            this.positions.delete(job.id);
            this.acceptedIds.add(job.id);
            if (tier(job) !== queuePriority.dream) this.modelIdleSince = undefined;
            const previousLoad = this.loaded.get(resource);
            this.loaded.set(resource, job);
            this.submitting.add(job.id);
            try {
              const { deferredBeforeSubmission, ...observation } = await this.adapter.submit(
                job,
                residentModel || undefined,
              );
              const latest = this.store.job(job.ownerId, job.id)!;
              if (terminalStatuses.has(latest.status)) continue;
              if (deferredBeforeSubmission) {
                this.acceptedIds.delete(job.id);
                if (this.loaded.get(resource) === job) {
                  if (previousLoad) this.loaded.set(resource, previousLoad);
                  else this.loaded.delete(resource);
                }
                this.adapter.releaseAdmission?.(job);
                const waiting = { ...latest, admittedAt: undefined };
                if (latest.cancelRequested) {
                  const cancelled = this.store.save({ ...waiting, status: "cancelled" });
                  await this.adapter.settled?.(cancelled);
                } else wait(waiting, observation.reason || "Waiting for a resident model.");
                skipped.push(job);
                continue;
              }
              const observed = { ...latest, ...observation };
              if (observation.fallBack && (await this.continueLocally(observed))) continue;
              let submitted = this.store.save(
                observation.status === "completed" ? this.saving(observed) : observed,
              );
              if (observation.status === "completed") {
                const saved = await this.adapter.saveOutputs(submitted);
                submitted = this.store.save({ ...submitted, ...saved, status: savedStatus(saved) });
                this.noteCompleted(submitted);
              }
              if (latest.cancelRequested && !terminalStatuses.has(observation.status))
                await this.adapter.cancel(submitted);
              if (terminalStatuses.has(observation.status)) {
                await this.adapter.settled?.(submitted);
                continue;
              }
            } catch (error) {
              const latest = this.store.job(job.ownerId, job.id)!;
              if (terminalStatuses.has(latest.status)) continue;
              this.store.save({
                ...latest,
                reason: `Submission outcome is unknown; checking before any retry: ${(error as Error).message}`,
              });
            } finally {
              this.submitting.delete(job.id);
            }
            // A resource with another free slot starts its next candidate in this pass.
            if (--room > 0) {
              running.set(resource, [...(running.get(resource) ?? []), job]);
              costs = loadOrder(resource, next, fifo);
              showRemaining();
              continue;
            }
            for (const pending of candidates) {
              const latest = this.store.job(pending.ownerId, pending.id)!;
              if (["queued", "waiting"].includes(latest.status) && !this.acceptedIds.has(latest.id))
                wait(latest, "Waiting for earlier work to finish and save its outputs.");
            }
            break;
          }
        } finally {
          this.scheduling.delete(resource);
        }
        if (recheck) await this.admit();
      }),
    );
  }

  /**
   * Whether accepted work has shown no new progress for its stallMinutes (a hung run keeps its
   * worker from all other work). Saving work has its outputs and keeps trying.
   */
  private stalled(job: OwnedJob) {
    if (
      job.operation === "upscale" ||
      (!job.cancelRequested && job.resource.startsWith("provider:")) ||
      !["starting", "running"].includes(job.status)
    )
      return false;
    const { value, max, node, phase } = (job.progress ?? {}) as Record<string, unknown>;
    const key = JSON.stringify([job.status, value, max, node, phase]);
    const seen = this.progressSeen.get(job.id);
    if (seen?.key !== key) {
      this.progressSeen.set(job.id, { key, at: this.now() });
      return false;
    }
    return this.now() - seen.at >= stallMinutes(job) * 60_000;
  }

  /** Requests a stall stop without releasing a slot or lease on an unconfirmed response. */
  private async stopStalled(job: OwnedJob) {
    const minutes = job.stallTimeout ?? stallMinutes(job);
    this.progressSeen.delete(job.id);
    if (!job.cancelRequested && !job.stallTimeout) {
      logWarning("Run stalled", { job: job.id, worker: job.resource, minutes });
      job = this.store.save({ ...job, stallTimeout: minutes, reason: stalledStopReason(minutes) });
    }
    let outcome;
    try {
      outcome = await this.adapter.cancel(job);
    } catch (error) {
      logWarning("Could not confirm stalled generation stopped", {
        job: job.id,
        reason: (error as Error).message,
      });
      return;
    }
    const latest = this.store.job(job.ownerId, job.id)!;
    if (
      outcome?.status === "cancelled" &&
      !terminalStatuses.has(latest.status) &&
      latest.status !== "saving"
    )
      await this.finishStopped({
        ...latest,
        status: "cancelled",
        progress: undefined,
        reason: outcome.reason || "Cancelled.",
      });
  }

  /**
   * Queues a cloud job refused for quota or moderation again in place, on the local model
   * `fallBack` picks, once: the same job continues there, recording `input.fallbackFrom`. False
   * leaves it to fail.
   */
  private async continueLocally(job: OwnedJob) {
    if (job.cancelRequested || job.input.fallbackFrom || !this.adapter.fallBack) return false;
    const local = await this.adapter.fallBack(job).catch((error: Error) => {
      logWarning("Couldn't move a refused cloud job to a local model", {
        job: job.id,
        reason: error.message,
      });
      return undefined;
    });
    const latest = this.store.job(job.ownerId, job.id);
    if (!local || !latest || latest.cancelRequested || terminalStatuses.has(latest.status))
      return false;
    this.acceptedIds.delete(job.id);
    this.progressSeen.delete(job.id);
    this.adapter.releaseAdmission?.(job);
    this.store.save({
      ...latest,
      ...local,
      backend: local.resource.startsWith("worker:")
        ? local.resource.slice("worker:".length)
        : undefined,
      status: "queued",
      reason: "",
      providerJobId: undefined,
      admittedAt: undefined,
      progress: undefined,
      items: [],
      outputs: [],
    });
    logEvent("Moved a refused cloud job to a local model", {
      job: job.id,
      profile: modelOf(local.input),
      worker: local.resource,
    });
    return true;
  }

  /** Finalises confirmed provider work, and retries an automatic stall on another worker once. */
  private async finishStopped(job: OwnedJob) {
    this.progressSeen.delete(job.id);
    const minutes = !job.cancelRequested && !job.permanent && job.stallTimeout;
    const finished = this.store.save({
      ...job,
      stallTimeout: undefined,
      ...(minutes && {
        status: "failed",
        reason: `Stopped: no progress for ${minutes} min.`,
        progress: undefined,
      }),
    });
    await this.adapter.settled?.(finished);
    if (!minutes || job.retried) return;
    const busy = new Set(
      this.store
        .openJobs()
        .filter((other) => this.acceptedIds.has(other.id))
        .map((other) => other.resource),
    );
    const others = (this.adapter.alternatives?.(job) ?? []).filter(
      (resource) => resource !== job.resource,
    );
    const target = others.find((resource) => !busy.has(resource)) ?? others[0];
    if (!target) return;
    const retry = this.again(finished, target);
    if (retry)
      logEvent("Retry for stalled job", {
        job: job.id,
        replacement: retry.id,
        worker: retry.resource,
      });
  }

  /**
   * Queues a failed job once more on its own or another resource, keeping its tier, set and Dream
   * origin; a job queued again this way only fails the next time.
   */
  again(job: OwnedJob, resource = job.resource): OwnedJob | undefined {
    if (job.retried) return;
    try {
      return this.requeue(job, { id: job.id, automatic: true }, resource);
    } catch (error) {
      if (!(error instanceof DreamCeilingError)) throw error;
      if (job.memoryRecovery) this.store.save({ ...job, memoryRecovery: undefined });
    }
  }

  /**
   * A job waiting behind another job on a busy worker moves to an idle one that can run it, one per
   * idle worker, higher tiers first; an idle worker with the job's model loaded goes first, then the
   * first idle worker for manual work and the last for background work. Model affinity only orders
   * idle workers: it never keeps work waiting while one that can run it is idle. A job on an idle
   * worker without its model moves only to an idle worker that has it, and a job never moves behind
   * work of its rank or higher, which that worker starts first. Updates `all` in place.
   */
  private rebalance(
    all: OwnedJob[],
    occupied: Set<string>,
    rank: (job: OwnedJob) => number,
    held: (job: OwnedJob) => boolean,
    finishedBatches: ReadonlySet<string>,
  ) {
    if (!this.adapter.alternatives) return;
    const pending = (job: OwnedJob) =>
      ["queued", "waiting"].includes(job.status) && !this.acceptedIds.has(job.id) && !held(job);
    // An unknown model never matches, so without model information nothing moves for affinity.
    const hasModel = (resource: string, job: OwnedJob) => {
      const loaded = this.loaded.get(resource);
      return (
        Boolean(modelOf(job.input)) &&
        loaded !== undefined &&
        modelOf(loaded.input) === modelOf(job.input)
      );
    };
    const taken = new Set<string>();
    const batches = new Map<string, OwnedJob[]>();
    for (const job of all)
      if (job.queueBatch)
        batches.set(job.queueBatch, [...(batches.get(job.queueBatch) || []), job]);
    // A job whose own worker can't take it now (not reachable, or stopped) moves as from a busy one.
    const stranded = (job: OwnedJob) => {
      if (!job.resource.startsWith("worker:")) return false;
      const ready = this.adapter.alternatives!(job);
      return ready.length > 0 && !ready.includes(job.resource);
    };
    const movable = all
      .map((job, index) => ({ job, index }))
      .filter(
        ({ job }) =>
          pending(job) &&
          (occupied.has(job.resource) ||
            stranded(job) ||
            (modelOf(job.input) && !hasModel(job.resource, job))) &&
          !this.scheduling.has(job.resource),
      )
      .sort((a, b) => mediaRank(a.job) - mediaRank(b.job));
    for (const { job } of movable) {
      const batch = job.queueBatch ? batches.get(job.queueBatch)! : [job];
      const members = batch.filter(pending);
      // One prompt's split Count moves its waiting jobs as a unit. Once part of it starts, the rest
      // keep that worker unless it can't take them.
      if (
        job.queueBatch &&
        (job.id !== members[0].id ||
          ((members.length < batch.length || finishedBatches.has(job.queueBatch)) &&
            !stranded(job)))
      )
        continue;
      const targets = this.adapter
        .alternatives(job)
        .filter(
          (resource) =>
            resource !== job.resource &&
            !taken.has(resource) &&
            !occupied.has(resource) &&
            !this.scheduling.has(resource) &&
            !all.some(
              (other) => other.resource === resource && pending(other) && rank(other) <= rank(job),
            ),
        );
      const target =
        targets.find((resource) => hasModel(resource, job)) ??
        (!occupied.has(job.resource) && !stranded(job)
          ? undefined
          : tier(job) === queuePriority.manual
            ? targets[0]
            : targets.at(-1));
      if (!target) continue;
      taken.add(target);
      logEvent(`Moved job ${job.id} from ${job.resource} to ${target}`);
      this.store.db.exec("BEGIN IMMEDIATE");
      try {
        const moved = members.map((member) =>
          this.store.save({
            ...member,
            resource: target,
            backend: target.startsWith("worker:") ? target.slice("worker:".length) : member.backend,
            reason: "",
          }),
        );
        this.store.db.exec("COMMIT");
        for (const member of moved) all[all.findIndex((item) => item.id === member.id)] = member;
      } catch (error) {
        this.store.db.exec("ROLLBACK");
        throw error;
      }
    }
  }

  private saving(job: OwnedJob): OwnedJob {
    return { ...job, status: "saving", savingAt: job.savingAt ?? this.now() };
  }

  /**
   * A failed save keeps the job saving, to try again, unless its outputs are gone for good: then it
   * fails with the reason. Stop leaves accepted work to finish saving (frontend/AGENTS.md).
   */
  private async saveFailed(job: OwnedJob, error: Error & { gone?: boolean }) {
    const latest = this.store.job(job.ownerId, job.id)!;
    const tries = error.gone ? (this.goneSaves.get(job.id) ?? 0) + 1 : 0;
    if (tries < goneSaveTries) {
      if (tries) this.goneSaves.set(job.id, tries);
      else this.goneSaves.delete(job.id);
      this.store.save({
        ...latest,
        reason: `Waiting for the recorded generation: ${error.message}`,
      });
      return;
    }
    this.goneSaves.delete(job.id);
    const ended = this.store.save({
      ...latest,
      status: "failed",
      progress: undefined,
      reason: error.message,
    });
    await this.adapter.settled?.(ended);
  }

  async cancel(ownerId: string, id: string, waitingOnly = false): Promise<OwnedJob | undefined> {
    const job = this.store.job(ownerId, id);
    if (!job || terminalStatuses.has(job.status)) return job;
    if (waitingOnly && (!pendingStatuses.has(job.status) || this.acceptedIds.has(job.id)))
      return job;
    if (!this.acceptedIds.has(job.id)) {
      this.writing.get(job.id)?.abort();
      const cancelled = this.store.save({
        ...job,
        status: "cancelled" as const,
        reason:
          job.status === "writing"
            ? "Cancelled while writing the prompt."
            : "Cancelled before submission.",
      });
      if (!this.checkingEligibility.has(job.id)) await this.adapter.settled?.(cancelled);
      return cancelled;
    }
    const pending = this.store.save({
      ...job,
      cancelRequested: true,
      reason: "Cancelling the recorded generation.",
    });
    let outcome;
    try {
      outcome = await this.adapter.cancel(pending);
    } catch (error) {
      // The request stays recorded; recovery confirms the cancellation once the worker answers.
      logWarning(`Could not confirm cancelling job ${id}: ${(error as Error).message}`);
      throw error;
    }
    const latest = this.store.job(ownerId, id)!;
    if (
      outcome?.status !== "cancelled" ||
      terminalStatuses.has(latest.status) ||
      latest.status === "saving"
    )
      return latest;
    logWarning(`Cancelled job ${id} without its worker: ${outcome.reason}`);
    const cancelled = this.store.save({
      ...latest,
      status: "cancelled",
      progress: undefined,
      reason: outcome.reason || unreachableCancelReason,
      stallTimeout: undefined,
    });
    await this.adapter.settled?.(cancelled);
    return cancelled;
  }

  /**
   * Settings › Studio: ends an unfinished job for good. It is cancelled as usual; one whose
   * provider never confirms (a lost worker, a recording nothing can recover) is marked cancelled
   * anyway, so it stops holding its place.
   */
  async abandon(ownerId: string, id: string): Promise<OwnedJob | undefined> {
    const job = await this.cancel(ownerId, id).catch(() => this.store.job(ownerId, id));
    if (!job || terminalStatuses.has(job.status)) return job;
    const abandoned = this.store.save({
      ...job,
      status: "cancelled",
      progress: undefined,
      reason: "Ended by an administrator.",
      stallTimeout: undefined,
    });
    await this.adapter.settled?.(abandoned);
    return abandoned;
  }

  /**
   * Ends accepted work its worker can no longer be running, as after Settings › Workers' Restart:
   * cancelled where cancellation was asked, otherwise failed so it can be retried.
   */
  async end(ownerId: string, id: string, reason: string): Promise<OwnedJob | undefined> {
    const job = this.store.job(ownerId, id);
    if (!job || terminalStatuses.has(job.status)) return job;
    this.progressSeen.delete(id);
    const ended = this.store.save({
      ...job,
      status: job.cancelRequested ? "cancelled" : "failed",
      progress: undefined,
      reason: job.cancelRequested ? "Cancelled." : reason,
      stallTimeout: undefined,
    });
    await this.adapter.settled?.(ended);
    return ended;
  }

  retry(ownerId: string, id: string, clear = false): OwnedJob | undefined {
    const job = this.store.job(ownerId, id);
    if (!job || job.status !== "failed") return;
    return this.requeue(job, { id: job.id, clear });
  }

  /** Queues the job's input again as a new job, in the job's set and its place in the gallery. */
  requeue(job: OwnedJob, replaces?: QueuedCopy["replaces"], resource = job.resource): OwnedJob {
    const listed = job.items.find((item) => typeof item.createdAt === "string")?.createdAt as
      | string
      | undefined;
    const inputs =
      !replaces?.automatic && job.operation !== "upscale" && job.input.kind === "image"
        ? splitImageRuns(job.input, this.adapter.imageBatchSize?.(job.input))
        : [job.input];
    const firstId = inputs.length > 1 ? randomUUID() : undefined;
    const origin = {
      parentItemId: job.parentItemId,
      queueSet: job.queueSet || firstId,
      galleryAt: job.galleryAt || listed || job.createdAt,
      ...(replaces
        ? {
            priority: job.priority,
            dream: job.dream,
            faceRedo: job.faceRedo,
          }
        : {}),
      queueBatch: (replaces && job.queueBatch) || firstId,
    };
    return this.store.enqueueAll(
      job.ownerId,
      () => job.sessionId,
      inputs.map((input, index) => ({
        input,
        operation: job.operation,
        parentJobId: job.parentJobId,
        resource,
        requestedId: index === 0 ? firstId : undefined,
        origin,
        replaces: index === 0 ? replaces : undefined,
      })),
    )[0];
  }
}
