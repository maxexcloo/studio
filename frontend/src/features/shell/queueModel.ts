// The queue's rows from the jobs Studio lists: their dispatch order, the groups submitted together,
// which ones can move, and the status line each shows.
import type { StoreJob, StoreQueueState } from "studio-web/types";

import { plural } from "../../ui/plural";

export const isWaiting = (job: StoreJob) => job.status === "queued";
export const isActive = (job: StoreJob) => job.status === "running" || job.status === "cancelling";
export const isFailed = (job: StoreJob) => job.status === "failed";
export const isDream = (job: StoreJob) => job.origin === "dream";

/** Held by the account's pause, an administrator's hold or its group's pause. */
export const isHeld = (job: StoreJob, state?: StoreQueueState) =>
  isWaiting(job) &&
  !!state &&
  (state.paused || state.held || !!state.heldGroups?.includes(job.groupId));

/**
 * Running work first, then waiting work in Studio's order (position, then age) with Dream's after
 * the account's own, then failures, newest first.
 */
export function dispatchOrder(jobs: StoreJob[]) {
  const tier = (job: StoreJob) => (isActive(job) ? 0 : isWaiting(job) ? (isDream(job) ? 2 : 1) : 3);
  return [...jobs].sort(
    (a, b) =>
      tier(a) - tier(b) ||
      (tier(a) === 3
        ? b.id - a.id
        : (isWaiting(a) ? a.queuePosition - b.queuePosition : 0) || a.id - b.id),
  );
}

/** A row: one job, or the listed jobs of a group submitted together (Dream's by kind). */
export type QueueEntry = {
  id: string;
  jobs: StoreJob[];
  /** Studio's group, which its group actions act on; Dream's rows have none. */
  group?: number;
  title: string;
};

export const jobTitle = (job: StoreJob) =>
  job.prompt?.trim().split("\n")[0] ||
  (job.kind === "video" ? "Video Generation" : "Image Generation");

const dreamTitle = (kind: string) => (kind === "video" ? "Dream · Videos" : "Dream · Images");

/** The rows in dispatch order, each group where its first job is. */
export function queueEntries(jobs: StoreJob[]): QueueEntry[] {
  const key = (job: StoreJob) => (isDream(job) ? `dream:${job.kind}` : `group:${job.groupId}`);
  const members = new Map<string, StoreJob[]>();
  const ordered = dispatchOrder(jobs);
  for (const job of ordered) members.set(key(job), [...(members.get(key(job)) ?? []), job]);
  const entries: QueueEntry[] = [];
  const placed = new Set<string>();
  for (const job of ordered) {
    const id = key(job);
    const together = members.get(id)!;
    if (together.length < 2) {
      entries.push({
        id: String(job.id),
        jobs: [job],
        group: isDream(job) ? undefined : job.groupId,
        title: jobTitle(job),
      });
    } else if (!placed.has(id)) {
      placed.add(id);
      entries.push({
        id,
        jobs: together,
        group: isDream(job) ? undefined : job.groupId,
        title: isDream(job) ? dreamTitle(job.kind) : jobTitle(together[0]),
      });
    }
  }
  return entries;
}

/** A row moves when all its jobs wait and none is Dream's, which keeps its own tier. */
export const movable = (entry: QueueEntry) =>
  entry.jobs.every((job) => isWaiting(job) && !isDream(job));

/**
 * Positions for the waiting jobs once the movable rows take `order`: each job's place in the new
 * order, ahead of work submitted later (position 0). Only jobs whose position changes are listed.
 */
export function newPositions(order: QueueEntry[]) {
  const jobs = order.flatMap((entry) => entry.jobs);
  return jobs
    .map((job, index) => ({
      id: job.id,
      position: index - jobs.length,
      current: job.queuePosition,
    }))
    .filter((job) => job.position !== job.current)
    .map(({ id, position }) => ({ id, position }));
}

/** Each unheld waiting job's place in line, counting from 1. */
export function linePositions(jobs: StoreJob[], state?: StoreQueueState) {
  const line = dispatchOrder(jobs).filter((job) => isWaiting(job) && !isHeld(job, state));
  return new Map(line.map((job, index) => [job.id, index + 1]));
}

const labels: Record<string, string> = {
  cancelled: "Cancelled",
  cancelling: "Stopping",
  done: "Completed",
  failed: "Failed",
  queued: "Waiting",
  running: "Generating",
};

/** The row's status: what it is doing, its model, then its place in line or how far it got. */
export function jobStatus(
  job: StoreJob,
  modelName: (id: string) => string,
  place?: number,
  held = false,
) {
  // A run with no progress yet is still loading its model or handing over to Radiance.
  const label =
    job.status === "running" && job.progress === 0 ? "Starting" : (labels[job.status] ?? "Queued");
  return [
    label,
    modelName(job.model),
    held && "Paused",
    !held && place && `#${place} in Queue`,
    job.status === "running" && job.progress > 0 && `${job.progress}%`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Why a job waits or what went wrong: Radiance's error for a failure. */
export function jobReason(job: StoreJob, held = false) {
  if (isFailed(job)) return job.error ?? "";
  if (job.status === "cancelling") return "Waiting for the provider to confirm.";
  return isWaiting(job) && !held ? "Waiting to start." : "";
}

/** A group's line: how much runs, waits and failed, and whether it is paused. */
export function groupSummary(jobs: StoreJob[], held: boolean) {
  const count = (test: (job: StoreJob) => boolean) => jobs.filter(test).length;
  return [
    count(isActive) && `${count(isActive)} Generating`,
    count(isWaiting) && `${count(isWaiting)} Waiting`,
    count(isFailed) && `${count(isFailed)} Failed`,
    held && "Paused",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What a run asked for in short: model, size, length, steps, seed and outputs. */
export function settingChips(job: StoreJob, modelName: (id: string) => string) {
  const summary = job.requestSummary ?? {};
  const model = modelName(job.model);
  const steps = summary.steps && !new RegExp(`\\b${summary.steps}\\s*steps?\\b`, "i").test(model);
  return [
    model,
    summary.size?.replace("x", " × ") || summary.aspectRatio,
    job.kind === "video" && summary.seconds && `${summary.seconds} s`,
    steps && plural(summary.steps!, "Step"),
    summary.seed && `Seed ${summary.seed}`,
    (summary.count ?? 1) > 1 && `${summary.count} Outputs`,
  ].filter(Boolean) as string[];
}
