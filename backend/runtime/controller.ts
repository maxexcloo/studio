import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { plural } from "../../shared/plural.ts";
import {
  type RuntimeOperation,
  type RuntimePodLog,
  type RuntimePreview,
  type RuntimeQueueCancel,
  type RuntimeQueueStatus,
  type RuntimeStatus,
  type WorkloadPhase,
  samePlacement,
} from "../../shared/runtime.ts";
import type { ServiceKind } from "../../shared/services.ts";
import { logEvent } from "../crash-log.js";
import { RadianceClient } from "../providers/radiance.ts";
import type { DeploymentState } from "./kubernetes.ts";

/** One Kubernetes deployment Studio may scale between 0 and 1 replicas (runtime/workloads.ts). */
export interface Workload {
  /** The deployment's name. */
  id: string;
  label: string;
  kind: ServiceKind;
  namespace: string;
  deployment: string;
  /** The node pool whose GPUs it claims, and how many. */
  pool: string;
  gpus: number;
  url: string;
  dashboardUrl?: string;
  /** With the text capability: the gateway model it serves (STUDIO_LOCAL_TEXT_MODEL). */
  model?: string;
  /** With the text capability: whether its text models read images. */
  vision?: boolean;
  /** Its worker id (workers.js), for workers derived from workloads. */
  worker?: string;
  /** What it runs, else its kind: `image`, `video` and `text` (local text while it runs). */
  capabilities?: string[];
  /** Its backend (workers.js): comfyui unless it says radiance. */
  backend?: string;
}

/** Whether a workload serves local text while it runs. */
export const servesText = (workload: Workload) => workload.capabilities?.includes("text") === true;

interface RuntimeEngine {
  state(workload: Workload): Promise<DeploymentState>;
  scale(workload: Workload, replicas: number): Promise<void>;
  logs(workload: Workload, lines: number): Promise<RuntimePodLog[]>;
}

export class RuntimeUnavailable extends Error {
  status = 503;
}
export class RuntimeConflict extends Error {
  status = 409;
}
export class RuntimeRequestError extends Error {
  status = 400;
}

export interface RuntimeRecord {
  /** The placement last applied in Studio; a deployment stopped outside Studio is drift from it. */
  desired?: string[];
  /** The administrator's placement while an automatic swap for ComfyUI work replaces `desired`. */
  home?: string[];
  operations: RuntimeOperation[];
}
export interface RuntimeStore {
  read(): RuntimeRecord | undefined;
  write(record: RuntimeRecord): void;
}

export interface WaitingOptions {
  includeModelWait?: boolean;
  foregroundOnly?: boolean;
}

/** The generation queue's work on each workload (generation-queue.js). */
export interface WorkloadQueue {
  /** Each workload's accepted jobs and a preview of the queue waiting to start. */
  load(workloads: string[]): RuntimeQueueStatus["workloads"];
  /** The lowest scheduling rank of unpaused work waiting to start on a workload; Infinity if none. */
  waitingTier(workload: string, options?: WaitingOptions): number;
  /** When the oldest such job of that rank was queued, in epoch milliseconds; Infinity if none. */
  waitingSince(workload: string, rank: number, options?: WaitingOptions): number;
  /** The reason a failed job needs Radiance to free its host memory. */
  memoryFailure?(workload: string): string | undefined;
  /** Queues the failed jobs again after the old pod is gone. */
  retryMemoryFailures?(workload: string): void;
  /** Cancels every queued and running job routed to a workload. */
  cancel(workload: string): Promise<RuntimeQueueCancel>;
  /** Releases leases whose work is confirmed absent: jobs ended, gone or not yet accepted. */
  releaseStale(): void;
  /** Ends the accepted work of a workload stopped without waiting for it. */
  end(workload: string): Promise<void>;
}

interface RuntimeLease {
  workload: Workload;
  /** Call only after outputs have been saved, or the operation has failed/cancelled. */
  release(): void;
}
interface Plan extends RuntimePreview {
  holders: string[];
}
interface Options {
  engine: RuntimeEngine;
  workloads: Workload[];
  /** GPUs per node pool. */
  pools: Record<string, number>;
  store?: RuntimeStore;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  timeouts?: { drain: number; stop: number; start: number };
  /** Whether Radiance itself shows no work, including text traffic Studio doesn't admit. */
  radianceIdle?: (workload: Workload) => Promise<boolean>;
}

const minutes = (ms: number) => plural(Math.round(ms / 60_000), "minute");
const historyLimit = 100;
/** Why work for a parked workload waits, in the words every surface uses. */
const parkedReason = (label: string) =>
  `${label} is stopped: an administrator can start it in Settings › Workers.`;
/** How long a swap for ComfyUI work outlasts its last waiting or running job. */
const swapIdleMs = 2 * 60_000;
/** How long automatic swaps wait after one to ComfyUI failed, and after Radiance returned. */
const swapRetryMs = 5 * 60_000;
const swapSettleMs = 60_000;
const noSwapWork = "No work is waiting for the GPU switch.";
/** Waiting work asks for its workload every second; an older ask has moved or gone. */
const wantedMs = 30_000;
/** How long Radiance has had no work before Studio restarts it to free host memory. */
const quietMs = 60_000;
// Settings › Workers' note while restartWhenIdle waits to free a Radiance pod's host memory.
const memoryRecoveryReason =
  "Restarts once idle to free host memory, then retries the work that failed.";
const isRadiance = (workload: Workload) => workload.backend === "radiance";
const isSwappable = (workload: Workload) => !isRadiance(workload);
const needsStartApproval = (workload: Workload) =>
  workload.backend === "comfyui" ||
  (!workload.backend && (workload.kind === "image" || workload.kind === "video"));
/** A store for a runtime document that lasts only as long as the process. */
export const memoryStore = <T>() => {
  let stored: T | undefined;
  return { read: () => stored, write: (value: T) => (stored = structuredClone(value)) };
};

/** A deployment holds its GPUs while it should run or while any of its pods still exists. */
const holds = (state: DeploymentState) => state.replicas > 0 || state.pods > 0;

/**
 * Admission owns accepted operations through saving and streaming, not only generation. One
 * operation at a time changes replicas: it drains and stops the workloads leaving the GPUs, waits
 * for their pods to go, then starts the new ones and waits for them to be ready.
 */
export class RuntimeController {
  readonly workloads: Workload[];
  readonly pools: Record<string, number>;
  /** Settles when the running operation finishes; for tests and shutdown. */
  settled: Promise<void> = Promise.resolve();
  private active = new Map<string, number>();
  /** When waiting work last asked for each unplaced ComfyUI workload, in first-asked order. */
  private wanted = new Map<string, number>();
  /** When work on a temporary placement last waited or finished; a swap outlasts it by swapIdleMs. */
  private swapUsedAt: number;
  /** Until when waiting ComfyUI work doesn't swap the GPUs, and why it waits. */
  private swapHold?: { until: number; reason: string };
  /** When the last automatic switch began, and whether it went to the administrator's placement. */
  private turn?: { home: boolean; at: number };
  /** When work last started or finished on each workload. */
  private usedAt = new Map<string, number>();
  private stopping = new Set<string>();
  private stopListeners = new Set<(id: string) => void>();
  private changeListeners = new Set<() => void>();
  private current?: RuntimeOperation;
  /** Who cancelled the running change, which stops at its next check. */
  private cancelledBy?: string;
  private claimed = false;
  private queue?: WorkloadQueue;
  /** Workloads the running change stops without waiting for their accepted work. */
  private forced = new Set<string>();
  /** The running change is waiting for accepted work on the workloads it stops. */
  private draining: false | "placement" | "swap" = false;
  private record: RuntimeRecord;
  private engine: RuntimeEngine;
  private store: RuntimeStore;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private pollMs: number;
  private timeouts: { drain: number; stop: number; start: number };
  private radianceIdle: (workload: Workload) => Promise<boolean>;

  constructor({
    engine,
    workloads,
    pools,
    store = memoryStore<RuntimeRecord>(),
    now = Date.now,
    sleep = delay,
    pollMs = 2000,
    timeouts = { drain: 30 * 60_000, stop: 5 * 60_000, start: 20 * 60_000 },
    radianceIdle = (workload) => new RadianceClient(workload.url).idle(),
  }: Options) {
    this.radianceIdle = radianceIdle;
    this.engine = engine;
    this.workloads = workloads;
    this.pools = pools;
    this.store = store;
    this.now = now;
    this.sleep = sleep;
    this.pollMs = pollMs;
    this.timeouts = timeouts;
    this.record = store.read() ?? { operations: [] };
    // An operation cannot survive a restart; say so in its record rather than leave it running.
    let interrupted = false;
    for (const operation of this.record.operations)
      if (operation.status === "running") {
        // Scaling steps are the only ones that change anything; without one, what ran still runs.
        if (
          operation.type === "apply" &&
          !operation.steps.some((step) => /^(Stopping|Starting) /.test(step.message))
        )
          this.record.desired = operation.before;
        if (
          operation.type === "restart" &&
          operation.steps.some((step) => step.message.startsWith("Stopping "))
        )
          this.record.desired ??= operation.target;
        Object.assign(operation, {
          status: "interrupted",
          finishedAt: this.timestamp(),
          error: "Studio restarted during this change.",
          progress: "Interrupted by a Studio restart.",
        });
        interrupted = true;
      }
    this.settleHome();
    if (interrupted) this.save();
    this.swapUsedAt = this.now();
  }

  /**
   * Radiance holds the GPUs while an administrator's placement includes it, and eligible waiting work
   * can swap in on demand (swapOnDemand). A placement without Radiance pauses swapping until
   * Radiance is placed again. Undefined without a Radiance workload or a placement.
   */
  get swaps(): "automatic" | "paused" | undefined {
    const placed = this.record.home ?? this.record.desired;
    if (!placed || !this.workloads.some(isRadiance)) return undefined;
    return placed.some((id) => this.workloads.some((item) => item.id === id && isRadiance(item)))
      ? "automatic"
      : "paused";
  }

  /** Keep waiting jobs on workers that are starting, may return or can be started by approval. */
  keepsWaitingWork(url: string): boolean {
    const address = url.replace(/\/+$/, "");
    return this.workloads.some(
      (workload) =>
        workload.url.replace(/\/+$/, "") === address &&
        (this.current?.start.includes(workload.id) ||
          this.record.home?.includes(workload.id) ||
          (this.swaps === "automatic" && isSwappable(workload))),
    );
  }
  /** A swap has ended once the placement is the administrator's again. */
  private settleHome() {
    const { home, desired } = this.record;
    if (home && desired && samePlacement(home, desired)) delete this.record.home;
  }

  private timestamp() {
    return new Date(this.now()).toISOString();
  }
  private save() {
    this.store.write(this.record);
  }
  private workload(id: string) {
    const workload = this.workloads.find((item) => item.id === id);
    if (!workload) throw new RuntimeRequestError(`${id} is not a configured workload.`);
    return workload;
  }

  /** Accepted operations per workload; synchronous, for admission-aware callers. */
  status() {
    return this.workloads.map((workload) => ({
      id: workload.id,
      kind: workload.kind,
      acceptedOperations: this.active.get(workload.id) ?? 0,
    }));
  }

  /** The tail of each of a workload's pods' logs, read only. */
  async logs(id: string, lines: number) {
    return { pods: await this.engine.logs(this.workload(id), lines) };
  }

  /** The workloads running `kind` the cluster has scaled up (replicas > 0), ready or not. */
  async running(kind: ServiceKind) {
    const workloads = this.workloads.filter((workload) =>
      (workload.capabilities ?? [workload.kind]).includes(kind),
    );
    const states = await Promise.all(workloads.map((workload) => this.engine.state(workload)));
    return workloads.filter((_, index) => states[index].replicas > 0);
  }

  /** Scaled to zero on purpose: not while Studio's last placement (outside a change) has it running. */
  private isParked(workload: Workload, state: DeploymentState) {
    return (
      state.replicas === 0 && (Boolean(this.current) || !this.record.desired?.includes(workload.id))
    );
  }
  private phase(workload: Workload, state: DeploymentState): WorkloadPhase {
    if (state.replicas > 0) return state.ready > 0 ? "running" : "starting";
    if (state.pods > 0) return "stopping";
    return this.isParked(workload, state) ? "parked" : "down";
  }

  private parkedCache?: { until: number; result: Promise<Set<string>> };
  /**
   * The workloads deliberately scaled to zero, cached for five seconds since every status read asks;
   * a change forgets it as it begins and ends.
   * A deployment Studio cannot read is not parked, so its worker still shows as down.
   */
  parked(): Promise<Set<string>> {
    if (this.parkedCache && this.parkedCache.until > this.now()) return this.parkedCache.result;
    const result = Promise.all(
      this.workloads.map((workload) =>
        this.engine.state(workload).then(
          (state) => (this.isParked(workload, state) ? workload.id : ""),
          () => "",
        ),
      ),
    ).then((ids) => new Set(ids.filter(Boolean)));
    this.parkedCache = { until: this.now() + 5000, result };
    return result;
  }

  private admissionStates = new Map<string, { until: number; state: Promise<DeploymentState> }>();
  /**
   * A workload's state as admission reads it, shared for two seconds by the jobs that wait on it
   * each queue tick; a change forgets it (begin).
   */
  private admissionState(workload: Workload) {
    const kept = this.admissionStates.get(workload.id);
    if (kept && kept.until > this.now()) return kept.state;
    const state = this.engine.state(workload);
    const entry = { until: this.now() + 2000, state };
    this.admissionStates.set(workload.id, entry);
    state.catch(() => {
      if (this.admissionStates.get(workload.id) === entry) this.admissionStates.delete(workload.id);
    });
    return state;
  }

  private async states() {
    const states = new Map<string, DeploymentState>();
    await Promise.all(
      this.workloads.map(async (workload) => {
        states.set(workload.id, await this.engine.state(workload));
      }),
    );
    return states;
  }

  queueStatus(): RuntimeQueueStatus {
    return { workloads: this.queue?.load(this.workloads.map(({ id }) => id)) ?? {} };
  }

  async observe(): Promise<RuntimeStatus> {
    const observed = await Promise.all(
      this.workloads.map((workload) =>
        this.engine.state(workload).then(
          (state) => ({ workload, state }),
          (error: Error) => ({ workload, error: error.message }),
        ),
      ),
    );
    const used: Record<string, number> = {};
    for (const entry of observed)
      if ("state" in entry && holds(entry.state))
        used[entry.workload.pool] = (used[entry.workload.pool] ?? 0) + entry.workload.gpus;
    const swaps = this.swaps;
    const placement = this.record.home ?? this.record.desired;
    const loads = this.queueStatus().workloads;
    return {
      ...(swaps ? { swaps } : {}),
      ...(placement ? { placement: [...placement] } : {}),
      pools: Object.entries(this.pools).map(([id, capacity]) => ({
        id,
        capacity,
        used: used[id] ?? 0,
      })),
      ...(this.current ? { operation: structuredClone(this.current) } : {}),
      history: structuredClone(this.record.operations.slice(0, 20)),
      workloads: observed.map((entry) => {
        const { workload } = entry;
        const load = loads[workload.id];
        const base = {
          id: workload.id,
          label: workload.label,
          kind: workload.kind,
          ...(servesText(workload) ? { text: true as const } : {}),
          pool: workload.pool,
          gpus: workload.gpus,
          ...(workload.dashboardUrl ? { dashboardUrl: workload.dashboardUrl } : {}),
          acceptedOperations: this.active.get(workload.id) ?? 0,
          ...(isRadiance(workload) ? { radiance: true as const } : {}),
          ...(needsStartApproval(workload) ? { startApproval: true as const } : {}),
          ...(load?.jobs.length ? { jobs: load.jobs } : {}),
          ...(load?.queued ? { queued: load.queued } : {}),
        };
        if (!("state" in entry))
          return {
            ...base,
            phase: "unknown" as const,
            replicas: 0,
            ready: 0,
            reason: entry.error,
          };
        const { state } = entry;
        const phase = this.phase(workload, state);
        return {
          ...base,
          phase,
          replicas: state.replicas,
          ready: state.ready,
          // Flux upgrades reset the GPU releases to zero replicas: drift from Studio's placement.
          ...(phase === "down"
            ? { reason: "Stopped outside Studio; its last placement had it running." }
            : isRadiance(workload) && this.queue?.memoryFailure?.(workload.id)
              ? { reason: memoryRecoveryReason }
              : state.reason
                ? { reason: state.reason }
                : {}),
        };
      }),
    };
  }

  private validate(requested: string[]) {
    const target = [...new Set(requested)];
    for (const id of target) this.workload(id);
    for (const [pool, capacity] of Object.entries(this.pools)) {
      const needed = this.usage(target, pool);
      if (needed > capacity)
        throw new RuntimeRequestError(
          `The ${pool} pool has ${plural(capacity, "GPU")}; this placement needs ${needed}.`,
        );
    }
    return target;
  }

  private plan(target: string[], states: Map<string, DeploymentState>): Plan {
    const holders = this.workloads
      .filter((workload) => holds(states.get(workload.id)!))
      .map((workload) => workload.id);
    const signature = createHash("sha256")
      .update(JSON.stringify([[...target].sort(), holders]))
      .digest("hex")
      .slice(0, 16);
    const start = target.filter((id) => states.get(id)!.replicas === 0);
    return {
      target,
      holders,
      stop: holders.filter((id) => !target.includes(id)),
      start,
      ...(start.some((id) => needsStartApproval(this.workload(id))) && { startApproval: true }),
      keep: target.filter((id) => states.get(id)!.replicas > 0),
      signature,
    };
  }

  /** What applying this complete placement would stop and start; workloads left out stop. */
  async preview(requested: string[]): Promise<RuntimePreview> {
    const { holders: _holders, ...preview } = this.plan(
      this.validate(requested),
      await this.states(),
    );
    return preview;
  }

  private claim() {
    if (this.current)
      throw new RuntimeConflict(`Another runtime change is running: ${this.current.progress}`);
    if (this.claimed) throw new RuntimeConflict("Another runtime change is being prepared.");
    this.claimed = true;
  }

  /** Apply a previewed placement; the signature proves nothing changed since the preview. */
  async apply(requested: string[], signature: string, requestedBy: string) {
    this.claim();
    try {
      const target = this.validate(requested);
      const plan = this.plan(target, await this.states());
      if (plan.signature !== signature)
        throw new RuntimeConflict("The workloads changed since this preview; preview again.");
      // A placement by hand ends any automatic swap and decides whether swapping continues.
      delete this.record.home;
      return this.begin("apply", plan, requestedBy);
    } finally {
      this.claimed = false;
    }
  }

  /** Hears each change end, whether it completed or failed. */
  onChange(listener: () => void) {
    this.changeListeners.add(listener);
  }

  /** Hears the id of each workload Studio stops, including to restart it. */
  onStop(listener: (id: string) => void) {
    this.stopListeners.add(listener);
  }

  /** The queue whose work Settings › Workers shows and ends. */
  useQueue(queue: WorkloadQueue) {
    this.queue = queue;
  }

  /** Cancel Queue: every queued and running job routed to a workload. */
  cancelQueue(id: string) {
    const workload = this.workload(id);
    if (!this.queue) throw new RuntimeUnavailable("Studio's queue isn't running.");
    return this.queue.cancel(workload.id);
  }

  /**
   * Stop a running workload and start it again in place: scale to 0, wait for its pod to go, scale
   * to 1. `force` doesn't wait for Radiance's accepted work, which ends; a change already waiting
   * for that work stops waiting for it.
   */
  async restart(id: string, requestedBy: string, force = false) {
    const workload = this.workload(id);
    if (force && !isRadiance(workload))
      throw new RuntimeRequestError("Only Radiance restarts without waiting for its work.");
    if (force && this.draining && this.current?.stop.includes(id)) {
      this.forced.add(id);
      return structuredClone(this.current);
    }
    this.claim();
    try {
      const states = await this.states();
      if (states.get(id)!.replicas === 0)
        throw new RuntimeConflict(
          `${workload.label} is not running; only a running workload can be restarted.`,
        );
      const plan = this.plan(
        this.workloads.filter((item) => states.get(item.id)!.replicas > 0).map((item) => item.id),
        states,
      );
      if (force) this.forced.add(id);
      return this.begin("restart", { ...plan, stop: [id], start: [id] }, requestedBy);
    } finally {
      this.claimed = false;
    }
  }

  private begin(type: RuntimeOperation["type"], plan: Plan, requestedBy: string, swap = false) {
    const operation: RuntimeOperation = {
      id: randomUUID().replaceAll("-", ""),
      type,
      status: "running",
      requestedBy,
      startedAt: this.timestamp(),
      before: plan.holders,
      target: plan.target,
      stop: plan.stop,
      start: plan.start,
      progress: "Starting the change.",
      steps: [],
    };
    // Who or what changed the GPUs, and why: an administrator's account, a restore or a swap.
    logEvent(`GPU ${type === "restart" ? "restart" : "placement"}`, {
      by: requestedBy,
      before: plan.holders,
      stop: plan.stop,
      start: plan.start,
    });
    this.record.operations.unshift(operation);
    this.record.operations.length = Math.min(this.record.operations.length, historyLimit);
    if (type === "apply") this.record.desired = plan.target;
    this.save();
    this.current = operation;
    this.admissionStates.clear();
    this.parkedCache = undefined;
    for (const id of plan.stop) this.stopping.add(id);
    this.settled = this.run(operation, plan, swap);
    return structuredClone(operation);
  }

  private step(operation: RuntimeOperation, message: string) {
    if (operation.progress === message) return;
    operation.progress = message;
    operation.steps.push({ at: this.timestamp(), message });
    this.save();
  }

  /** Poll until `check` reports nothing to wait for, recording each new reason as progress. */
  private async until(
    operation: RuntimeOperation,
    limit: number,
    check: () => Promise<string | undefined>,
    consequence = "",
  ) {
    const deadline = this.now() + limit;
    for (;;) {
      if (this.cancelledBy) throw new Error(`Cancelled by ${this.cancelledBy}.`);
      const waiting = await check();
      if (waiting === undefined) return;
      if (this.now() >= deadline)
        throw new Error(`${waiting} Gave up after ${minutes(limit)}${consequence}.`);
      this.step(operation, waiting);
      await this.sleep(this.pollMs);
    }
  }

  private async run(operation: RuntimeOperation, plan: Plan, swap: boolean) {
    const label = (id: string) => this.workload(id).label;
    let scaled = false;
    try {
      // New work for a leaving workload waits (acquire refuses it); accepted work finishes and saves first.
      this.draining = swap ? "swap" : "placement";
      await this.until(
        operation,
        this.timeouts.drain,
        async () => {
          this.queue?.releaseStale();
          // Work can't run on a workload without pods, so its leases hold nothing back.
          const states = await this.states();
          const swapTier = this.swapTier();
          // The ComfyUI work the swap was for was cancelled or moved: Radiance stays.
          if (swapTier === Infinity) throw new Error(noSwapWork);
          if (
            swapTier !== undefined &&
            plan.stop.some(
              (id) => isRadiance(this.workload(id)) && this.queue!.waitingTier(id) < swapTier,
            )
          )
            return `Waiting for higher-priority work on ${plan.stop.map(label).join(", ")} first.`;
          const busy = plan.stop.filter(
            (id) => !this.forced.has(id) && this.active.get(id) && holds(states.get(id)!),
          );
          if (!busy.length) return;
          const count = busy.reduce((sum, id) => sum + (this.active.get(id) ?? 0), 0);
          return `Waiting for ${plural(count, "accepted operation")} on ${busy.map(label).join(", ")} to finish.`;
        },
        "; nothing was stopped",
      );
      this.draining = false;
      scaled = true;
      for (const id of plan.stop) {
        this.step(operation, `Stopping ${label(id)}.`);
        await this.engine.scale(this.workload(id), 0);
        for (const listener of this.stopListeners) listener(id);
        if (this.forced.has(id)) {
          this.step(operation, `Ending the accepted work on ${label(id)}.`);
          await this.queue?.end(id);
        }
      }
      // A GPU claim is released only when the pod is gone, so nothing starts before that.
      const leaving = [...new Set([...plan.stop, ...plan.start])];
      await this.until(operation, this.timeouts.stop, async () => {
        const states = await this.states();
        const lingering = leaving.filter(
          (id) => states.get(id)!.replicas === 0 && states.get(id)!.pods > 0,
        );
        if (lingering.length)
          return `Waiting for ${lingering.map(label).join(", ")} to release ${lingering.length === 1 ? "its GPU" : "their GPUs"}.`;
        // Consume each failure and queue its replacement before a new pod starts.
        for (const id of leaving)
          if (isRadiance(this.workload(id)) && !holds(states.get(id)!))
            this.queue?.retryMemoryFailures?.(id);
      });
      for (const id of plan.start) {
        this.step(operation, `Starting ${label(id)}.`);
        await this.engine.scale(this.workload(id), 1);
      }
      this.stopping.clear();
      await this.until(operation, this.timeouts.start, async () => {
        const states = await this.states();
        const pending = plan.start.filter((id) => states.get(id)!.ready === 0);
        if (!pending.length) return;
        const queue = this.queue;
        if (swap && queue) {
          const workers = plan.target.filter((id) => isSwappable(this.workload(id)));
          if (
            workers.every(
              (id) =>
                !this.active.get(id) &&
                !Number.isFinite(queue.waitingTier(id, { includeModelWait: true })),
            )
          ) {
            for (const id of workers) this.wanted.delete(id);
            throw new Error(noSwapWork);
          }
        }
        return pending
          .map((id) => `Waiting for ${label(id)}: ${states.get(id)!.reason ?? "Starting."}`)
          .join(" ");
      });
      Object.assign(operation, { status: "completed", progress: "Done." });
    } catch (error) {
      Object.assign(operation, {
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
        progress: "Failed.",
      });
    } finally {
      this.stopping.clear();
      this.forced.clear();
      this.admissionStates.clear();
      this.parkedCache = undefined;
      this.draining = false;
      operation.finishedAt = this.timestamp();
      operation.after = await this.states().then(
        (states) =>
          this.workloads.filter((item) => holds(states.get(item.id)!)).map((item) => item.id),
        () => undefined,
      );
      if (operation.after === undefined) delete operation.after;
      // A change that gave up before scaling anything, or was cancelled, leaves what runs as the
      // placement, so reconcile doesn't retry it as if the workloads had been stopped outside Studio.
      if (
        operation.type === "apply" &&
        operation.status === "failed" &&
        (!scaled || this.cancelledBy)
      )
        this.record.desired = operation.after ?? plan.holders;
      this.settleHome();
      this.cancelledBy = undefined;
      this.current = undefined;
      this.save();
      for (const listener of this.changeListeners) listener();
    }
  }

  /**
   * Admit work on the first ready candidate. Several deployments can serve one worker address (a
   * one- and a two-GPU video deployment behind one Service); the first is the one to start.
   */
  async acquire(
    candidates: string | string[],
    priority?: number,
    readyOnly = false,
  ): Promise<RuntimeLease> {
    const choices = this.workloads.filter((item) => [candidates].flat().includes(item.id));
    if (!choices.length) throw new RuntimeUnavailable("The selected workload is not configured.");
    const states = await Promise.all(choices.map((workload) => this.admissionState(workload)));
    // Checked after reading state, so an operation that began meanwhile still blocks admission.
    const swapTier = this.swapTier();
    const ready = choices.find(
      (workload, index) =>
        states[index].replicas > 0 &&
        states[index].ready > 0 &&
        (!this.stopping.has(workload.id) ||
          (isRadiance(workload) &&
            priority !== undefined &&
            swapTier !== undefined &&
            priority < swapTier)),
    );
    if (ready) {
      if (isRadiance(ready) && this.queue?.memoryFailure?.(ready.id))
        throw new RuntimeUnavailable(`Waiting for ${ready.label} to free host memory.`);
      return this.retain(ready.id);
    }
    if (readyOnly) throw new RuntimeUnavailable("Waiting for the selected worker to be ready.");
    const leaving = choices.find((workload) => this.stopping.has(workload.id));
    if (leaving)
      throw new RuntimeUnavailable(
        `Waiting for the runtime change to finish before using ${leaving.label}.`,
      );
    const index = states.findIndex((state) => state.replicas > 0);
    if (index >= 0) {
      const reason = states[index].reason;
      throw new RuntimeUnavailable(
        `Waiting for ${choices[index].label} to start.${reason && !["Loading.", "Starting."].includes(reason) ? ` ${reason}` : ""}`,
      );
    }
    const [workload] = choices;
    const parked = choices.every((item, index) => this.isParked(item, states[index]));
    if (parked && choices.every(needsStartApproval))
      throw new RuntimeUnavailable(
        `Waiting for ${workload.label} — approve its placement in Settings › Workers or MCP.`,
      );
    if (this.swaps === "automatic" && parked) {
      const onDemand = choices.find((item) => isSwappable(item) && !needsStartApproval(item));
      if (onDemand) {
        this.wanted.set(onDemand.id, this.now());
        this.swapUsedAt = this.now();
        void this.swapOnDemand().catch(() => {});
        const held = this.swapHold && this.swapHold.until > this.now();
        throw new RuntimeUnavailable(
          `Waiting for ${onDemand.label} — ${held ? this.swapHold!.reason : "Studio is switching the GPUs."}`,
        );
      }
      if (this.record.home) {
        if (priority !== undefined) void this.swapOnDemand().catch(() => {});
        throw new RuntimeUnavailable(
          `Waiting for ${workload.label} — Studio switches the GPUs back once the other work finishes.`,
        );
      }
    }
    throw new RuntimeUnavailable(
      parked
        ? parkedReason(workload.label)
        : `${workload.label} stopped outside Studio; Studio restores it once its GPUs are free.`,
    );
  }

  /** GPUs the given workloads claim in one pool. */
  private usage(ids: string[], pool: string) {
    return ids
      .map((id) => this.workload(id))
      .filter((item) => item.pool === pool)
      .reduce((sum, item) => sum + item.gpus, 0);
  }

  /**
   * The running workloads, those stopped outside Studio (restored with it) and `workload`, stopping
   * others in its pool to make room, idle ones first.
   */
  private placementWith(workload: Workload, states: Map<string, DeploymentState>) {
    const target = this.workloads
      .filter((item) => item.id === workload.id || !this.isParked(item, states.get(item.id)!))
      .map((item) => item.id);
    const candidates = target
      .filter((id) => id !== workload.id && this.workload(id).pool === workload.pool)
      .sort((a, b) => (this.active.get(a) ?? 0) - (this.active.get(b) ?? 0));
    while (this.usage(target, workload.pool) > this.pools[workload.pool] && candidates.length)
      target.splice(target.indexOf(candidates.shift()!), 1);
    return this.plan(this.validate(target), states);
  }

  /**
   * An explicit start, such as choosing a parked profile: the first candidate that is running,
   * else the first that fits beside what runs, else the first, stopping what it needs room from.
   * Apply the returned placement with its signature.
   */
  async previewStart(candidates: string[]): Promise<RuntimePreview> {
    const choices = candidates.map((id) => this.workload(id));
    if (!choices.length) throw new RuntimeRequestError("Name a workload to start.");
    const states = await this.states();
    const plans = choices.map((workload) => this.placementWith(workload, states));
    const { holders: _holders, ...preview } =
      plans.find((plan) => !plan.start.length && !plan.stop.length) ??
      plans.find((plan) => !plan.stop.length) ??
      plans[0];
    return preview;
  }

  /** Restore Studio's placement after an outside stop or an upgrade started the parked home worker. */
  async reconcile() {
    const desired = this.record.desired?.filter((id) =>
      this.workloads.some((item) => item.id === id),
    );
    if (!desired || this.current || this.claimed) return;
    this.claim();
    try {
      const states = await this.states();
      let plan = this.plan(desired, states);
      const home = this.record.home?.filter((id) => states.has(id));
      // Older temporary placements could start ComfyUI without approval. Restore home instead
      // when an outside stop would otherwise start one of those workloads again.
      if (
        home &&
        plan.start.some((id) => !home.includes(id) && needsStartApproval(this.workload(id)))
      )
        plan = this.plan(home, states);
      const startedHome = plan.stop.some((id) => this.record.home?.includes(id));
      if (
        !startedHome &&
        samePlacement(desired, plan.target) &&
        desired.every((id) => holds(states.get(id)!))
      )
        return;
      this.begin(
        "apply",
        plan,
        startedHome
          ? "restoring the last placement after an outside start"
          : "restoring the last placement after an outside stop",
      );
    } finally {
      this.claimed = false;
    }
  }

  /**
   * While swaps are automatic, called by eligible waiting work and every 30 seconds: place the
   * on-demand workloads waiting work asks for, in the order it first asked, as many as fit, keeping
   * placed ones that have work or are still asked for; what no longer fits, Radiance included,
   * stops once its accepted work finishes, as in any change. Once no on-demand work has waited or
   * run for swapIdleMs, the administrator's placement returns. Higher-priority foreground work
   * or a cancelled startup can return a free placement immediately, and Dream work waiting its
   * turn returns it once the accepted work finishes.
   */
  async swapOnDemand(returnUnused = false) {
    if (this.swaps !== "automatic" || this.current || this.claimed) return;
    this.claim();
    try {
      const now = this.now();
      for (const [id, at] of this.wanted) if (now - at > wantedMs) this.wanted.delete(id);
      const desired = this.record.desired ?? [];
      const home = this.record.home ?? desired;
      const comfy = this.workloads.filter(isSwappable).map((item) => item.id);
      const queue = this.queue;
      const canReturn = this.record.home && !comfy.some((id) => this.active.get(id));
      let foregroundReturn = false;
      let dreamReturn = false;
      if (queue) {
        const homeTier = Math.min(...home.map((id) => queue.waitingTier(id)));
        // Restarting Studio resets Dream's model timer even for work that asked for this swap.
        if (
          this.record.home &&
          desired.some((id) => {
            if (!comfy.includes(id)) return false;
            const tier = queue.waitingTier(id, { includeModelWait: true });
            return Number.isFinite(tier) && tier <= homeTier;
          })
        )
          this.swapUsedAt = now;
        const away = [...new Set([...desired, ...this.wanted.keys()])].filter(
          (id) => comfy.includes(id) && !home.includes(id),
        );
        const awayTier = Math.min(
          ...away.map((id) => queue.waitingTier(id, { includeModelWait: true })),
        );
        if (canReturn) {
          const foregroundTier = Math.min(
            ...home.map((id) => queue.waitingTier(id, { foregroundOnly: true })),
          );
          foregroundReturn = Number.isFinite(foregroundTier) && foregroundTier < awayTier;
        }
        // While only Dream work waits on both sides, the side with the best rank, then the oldest
        // job, holds the GPUs. At the same rank, a switch's side keeps them until the work that
        // waited there when it began has started, so a turn runs a batch rather than one job.
        const since = (ids: string[], includeModelWait = false) =>
          Math.min(...ids.map((id) => queue.waitingSince(id, homeTier, { includeModelWait })));
        const homeSince = since(home);
        const awaySince = since(away, true);
        const turn = this.turn;
        const turnHolds =
          turn && (turn.home ? homeSince : awaySince) < turn.at ? turn.home : undefined;
        dreamReturn =
          Number.isFinite(awayTier) &&
          [...home, ...away].every(
            (id) => !Number.isFinite(queue.waitingTier(id, { foregroundOnly: true })),
          ) &&
          (homeTier < awayTier || (homeTier === awayTier && (turnHolds ?? homeSince < awaySince)));
      }
      let target: string[];
      if (foregroundReturn || dreamReturn) target = home;
      else if (this.wanted.size) {
        if (this.swapHold && this.swapHold.until > now) return;
        const fits = (ids: string[]) =>
          Object.entries(this.pools).every(([pool, capacity]) => this.usage(ids, pool) <= capacity);
        const placedFirst = [...this.wanted.keys()].sort(
          (a, b) => Number(!desired.includes(a)) - Number(!desired.includes(b)),
        );
        target = desired.filter((id) => comfy.includes(id) && this.active.get(id));
        for (const id of [...placedFirst, ...desired])
          if (
            !target.includes(id) &&
            (home.includes(id) || !needsStartApproval(this.workload(id))) &&
            fits([...target, id])
          )
            target.push(id);
      } else if (canReturn && (returnUnused || now - this.swapUsedAt >= swapIdleMs)) target = home;
      else return;
      if (samePlacement(target, desired)) return;
      const states = await this.states();
      this.record.home = home;
      const names = (ids: string[]) => ids.map((id) => this.workload(id).label).join(", ");
      const back = target === home;
      const returnReason = foregroundReturn
        ? "for higher-priority waiting work"
        : dreamReturn
          ? "for Dream work waiting its turn"
          : returnUnused
            ? "after the waiting work went away"
            : `after ${minutes(swapIdleMs)} without waiting work`;
      this.turn = { home: back, at: now };
      const { id } = this.begin(
        "apply",
        this.plan(target, states),
        back
          ? `automatic: back to ${names(home)} ${returnReason}`
          : `automatic: switching to ${names(target)} for waiting work`,
        !back,
      );
      // Swapping straight back after Radiance returns, or retrying a failed swap at once, only
      // churns the GPUs.
      void this.settled.then(() => {
        const { status, error } = this.operation(id);
        if (back && status === "completed")
          this.swapHold = {
            until: this.now() + swapSettleMs,
            reason: "Studio switched the GPUs back moments ago.",
          };
        else if (!back && status === "failed") {
          if (error === noSwapWork && this.record.home)
            void this.swapOnDemand(true).catch(() => {});
          else if (error !== noSwapWork)
            this.swapHold = {
              until: this.now() + swapRetryMs,
              reason: `Studio couldn't switch the GPUs (${error}) and tries again in ${minutes(swapRetryMs)}.`,
            };
        }
      });
    } finally {
      this.claimed = false;
    }
  }

  /**
   * The tier of the ComfyUI work an automatic swap is draining Radiance for. Only higher-tier
   * Radiance jobs may still start.
   */
  private swapTier() {
    const operation = this.current;
    if (!this.queue || this.draining !== "swap" || !operation) return undefined;
    if (!operation.stop.some((id) => isRadiance(this.workload(id)))) return undefined;
    return Math.min(...operation.start.map((id) => this.queue!.waitingTier(id)));
  }

  /** Restart a workload with recorded host-memory failures once its queue and model server are idle. */
  async restartWhenIdle(signal?: AbortSignal) {
    const busy = () => signal?.aborted || this.current || this.claimed;
    for (const workload of this.workloads.filter(isRadiance)) {
      if (busy()) return;
      const { id } = workload;
      if (!this.queue?.memoryFailure?.(id)) continue;
      const state = await this.engine.state(workload);
      if (busy()) return;
      if (!holds(state)) {
        this.queue.retryMemoryFailures?.(id);
        continue;
      }
      const queueBusy = () => {
        const load = this.queue?.load([id])[id];
        return (
          this.active.get(id) ||
          load?.jobs.some((job) => job.status === "writing") ||
          this.now() - (this.usedAt.get(id) ?? 0) < quietMs
        );
      };
      if (!state.replicas || queueBusy()) continue;
      const idle = await this.radianceIdle(workload);
      if (busy()) return;
      const reason = this.queue.memoryFailure(id);
      if (idle && reason && !queueBusy())
        await this.restart(
          id,
          `automatic: freeing host memory after ${reason.replace(/^Radiance: /, "")}`,
        );
    }
  }

  /** Stop the running change at its next check; what it already stopped or started stays so. */
  cancel(id: string, requestedBy: string) {
    if (this.current?.id !== id) throw new RuntimeConflict("That change is no longer running.");
    this.cancelledBy = requestedBy;
    return structuredClone(this.current);
  }

  operation(id: string) {
    const operation = this.record.operations.find((item) => item.id === id);
    if (!operation) throw new RuntimeRequestError("No runtime operation has that id.");
    return structuredClone(operation);
  }

  /**
   * Restore this process's persisted accepted operations before admitting new traffic. Without
   * knowing which candidate served the work, every candidate is held.
   */
  retain(candidates: string | string[]): RuntimeLease {
    const held = this.workloads.filter((item) => [candidates].flat().includes(item.id));
    if (!held.length)
      throw new RuntimeUnavailable("The recorded workload is no longer configured.");
    for (const { id } of held) {
      this.active.set(id, (this.active.get(id) ?? 0) + 1);
      this.usedAt.set(id, this.now());
    }
    let released = false;
    return {
      workload: held[0],
      release: () => {
        if (released) return;
        released = true;
        if (held.some(isSwappable)) this.swapUsedAt = this.now();
        for (const { id } of held) {
          this.usedAt.set(id, this.now());
          const remaining = (this.active.get(id) ?? 1) - 1;
          if (remaining) this.active.set(id, remaining);
          else this.active.delete(id);
        }
      },
    };
  }
}
