import { pendingStatuses } from "../../../../shared/queue.ts";
import type { QueueJob } from "../../types";

/** The account's waiting jobs. Dream keeps its own tier. */
export const movableJob = (job: QueueJob) => !job.dream && pendingStatuses.has(job.status);

/** A set can move as a block only when all its waiting members have the same dispatch constraints. */
export function moveGroup(jobs: QueueJob[], groups: Record<string, string> | undefined) {
  const waiting = jobs.filter(movableJob);
  const group = groups?.[waiting[0]?.id];
  return group !== undefined && waiting.every((job) => groups?.[job.id] === group)
    ? group
    : undefined;
}
