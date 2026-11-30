import { activeStatuses, pendingStatuses } from "../../../../shared/queue.ts";
import type { QueueJob } from "../../types";

/** The account's waiting jobs. Dream keeps its own tier. */
export const movableJob = (job: QueueJob) => !job.dream && pendingStatuses.has(job.status);

/** The scheduler sends the visible waiting order separately from the stored drag order. */
export function jobsInDispatchOrder(jobs: QueueJob[], waiting?: string[]) {
  const active: QueueJob[] = [];
  const failed: QueueJob[] = [];
  const pending = new Map<string, QueueJob>();
  const waitingIds = new Set(waiting);
  for (const job of jobs) {
    const writing = waiting && job.status === "writing" && !waitingIds.has(job.id);
    if (activeStatuses.has(job.status) || writing) active.push(job);
    else if (pendingStatuses.has(job.status)) pending.set(job.id, job);
    else if (job.status === "failed") failed.push(job);
  }
  const ordered: QueueJob[] = [];
  for (const id of waitingIds) {
    const job = pending.get(id);
    if (!job) continue;
    ordered.push(job);
    pending.delete(id);
  }
  const unranked = [...pending.values()];
  return [
    ...active,
    ...ordered,
    ...unranked.filter((job) => !job.dream),
    ...unranked.filter((job) => job.dream),
    ...failed,
  ];
}

/** A set can move as a block only when all its waiting members have the same dispatch constraints. */
export function moveGroup(jobs: QueueJob[], groups: Record<string, string> | undefined) {
  const waiting = jobs.filter(movableJob);
  const group = groups?.[waiting[0]?.id];
  return group !== undefined && waiting.every((job) => groups?.[job.id] === group)
    ? group
    : undefined;
}
