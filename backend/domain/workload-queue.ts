import { queueJobTitle } from "../../shared/queue-labels.ts";
import { activeStatuses, terminalStatuses } from "../../shared/queue.ts";
import type { RuntimeJob, RuntimeQueueCancel } from "../../shared/runtime.ts";
import type { WaitingOptions, WorkloadQueue } from "../runtime/controller.ts";
import { logEvent, logWarning } from "../runtime/crash-log.ts";
import { type GenerationQueue, mediaRank } from "./queue.ts";
import { type OwnedJob, queuePriority } from "./store.ts";

/** Accepted work holds its workload until it finishes, as Studio retains it when it starts. */
export const acceptedWork = (job: OwnedJob) =>
  !terminalStatuses.has(job.status) &&
  (activeStatuses.has(job.status) || Boolean(job.providerJobId));

const endedReason = "Its worker was restarted while it ran.";

/**
 * Settings › Workers' view of the queue (runtime/controller.ts): each workload's accepted jobs,
 * Cancel Queue, the leases a change no longer waits for and work a forced restart ends. `leases`
 * holds the lease admission took for each job; `admitting` the jobs whose admission is under way.
 */
export function workloadQueue({
  queue,
  leases,
  admitting,
  workloads,
  endRun,
}: {
  queue: GenerationQueue;
  leases: Map<string, { release(): void }>;
  admitting: Set<string>;
  /** The workloads that can serve a job. */
  workloads(job: OwnedJob): string[];
  /** Stops a job's live run from saving anything more. */
  endRun(job: OwnedJob, status: "failed" | "cancelled", reason: string): void;
}): WorkloadQueue {
  const { store } = queue;
  const on = (workload: string) =>
    store.openJobs().filter((job) => workloads(job).includes(workload));
  const memoryFailures = (workload: string) =>
    store.pendingMemoryRecoveries().filter((job) => workloads(job).includes(workload));
  const waiting = (
    workload: string,
    { includeModelWait = false, foregroundOnly = false }: WaitingOptions = {},
  ) => {
    const held = store.queueHold();
    return on(workload).filter(
      (job) =>
        !acceptedWork(job) &&
        !held(job) &&
        (!foregroundOnly || job.priority !== queuePriority.dream) &&
        (includeModelWait || !queue.dreamModelWait(job)),
    );
  };
  const waitingLimit = 20;
  const row = (job: OwnedJob, queuePosition?: number): RuntimeJob => ({
    id: job.id,
    title: queueJobTitle(job).slice(0, 80),
    status: job.status,
    since: job.admittedAt === undefined ? job.createdAt : new Date(job.admittedAt).toISOString(),
    ...(job.reason ? { reason: job.reason } : {}),
    ...(queuePosition === undefined ? {} : { queuePosition }),
    ...(activeStatuses.has(job.status) && job.progress ? { progress: job.progress } : {}),
    ...(job.cancelRequested ? { cancelling: true as const } : {}),
  });
  return {
    load(ids) {
      const groups = new Map(
        ids.map((id) => [id, { active: [] as OwnedJob[], waiting: [] as OwnedJob[] }]),
      );
      for (const job of store.openJobs())
        for (const id of workloads(job)) {
          const group = groups.get(id);
          if (group)
            (acceptedWork(job) || queue.isWriting(job.id) ? group.active : group.waiting).push(job);
        }
      const place = (job: OwnedJob) => queue.queuePosition(job.id) ?? Infinity;
      return Object.fromEntries(
        [...groups].map(([id, { active, waiting }]) => [
          id,
          {
            jobs: [
              ...active.map((job) => row(job)),
              ...waiting
                .sort((a, b) => place(a) - place(b))
                .slice(0, waitingLimit)
                .map((job) => row(job, queue.queuePosition(job.id))),
            ],
            queued: waiting.length,
          },
        ]),
      );
    },
    waitingTier(workload, options) {
      return Math.min(...waiting(workload, options).map(mediaRank));
    },
    waitingSince(workload, rank, options) {
      return Math.min(
        ...waiting(workload, options)
          .filter((job) => mediaRank(job) === rank)
          .map((job) => Date.parse(job.createdAt)),
      );
    },
    memoryFailure(workload) {
      return memoryFailures(workload)[0]?.memoryRecovery;
    },
    retryMemoryFailures(workload) {
      for (const job of memoryFailures(workload)) {
        try {
          const retry = queue.again(job);
          if (!retry) continue;
          logEvent("Retry after freeing Radiance host memory", {
            job: job.id,
            replacement: retry.id,
          });
        } catch (error) {
          logWarning("Could not queue a job again after freeing host memory", {
            job: job.id,
            reason: (error as Error).message,
          });
        }
      }
    },
    async cancel(workload) {
      const counts: RuntimeQueueCancel = { cancelled: 0, cancelling: 0 };
      for (const job of on(workload)) {
        // A worker that can't confirm leaves the request recorded; the job counts as cancelling.
        const after = await queue
          .cancel(job.ownerId, job.id)
          .catch(() => store.job(job.ownerId, job.id));
        if (after?.status === "cancelled") counts.cancelled += 1;
        else if (after && !terminalStatuses.has(after.status)) counts.cancelling += 1;
      }
      return counts;
    },
    releaseStale() {
      const open = new Map(store.jobsById([...leases.keys()]).map((job) => [job.id, job]));
      for (const [id, lease] of leases) {
        const job = open.get(id);
        if (admitting.has(id) || (job && acceptedWork(job))) continue;
        lease.release();
        leases.delete(id);
      }
    },
    async end(workload) {
      // Saving work already has its outputs with Studio, so it finishes.
      for (const job of on(workload).filter(
        (item) => acceptedWork(item) && item.status !== "saving",
      )) {
        endRun(job, job.cancelRequested ? "cancelled" : "failed", endedReason);
        await queue.end(job.ownerId, job.id, endedReason);
      }
    },
  };
}
