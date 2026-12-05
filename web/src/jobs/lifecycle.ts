// The feed's view of a job: one phase per visible state, with the media to show for it.
import type { StoreJob } from "../api/types.gen.ts";
import type { Preview } from "../cache/jobs.ts";

export type JobPhase =
  | "cancelled"
  | "cancelling"
  | "done"
  | "failed"
  | "placeholder"
  | "queued"
  | "running";

export type FeedEntry = {
  error: string | undefined;
  job: StoreJob;
  /** Media created by a finished job, in order. */
  mediaIds: number[];
  phase: JobPhase;
  /** The latest partial image of each output while the job runs. */
  previews: Preview[];
  /** Progress from 0 to 100. */
  progress: number;
};

export function jobPhase(job: StoreJob): JobPhase {
  if (job.id < 0) return "placeholder";
  switch (job.status) {
    case "cancelled":
    case "cancelling":
    case "done":
    case "failed":
    case "queued":
    case "running":
      return job.status;
    default:
      throw new Error(`Unknown job status ${job.status}`);
  }
}

export function feedEntry(job: StoreJob, previews: Preview[] = []): FeedEntry {
  const phase = jobPhase(job);
  return {
    error: phase === "failed" ? (job.error ?? "") : undefined,
    job,
    mediaIds: phase === "done" ? (job.resultIds ?? []) : [],
    phase,
    previews: phase === "running" || phase === "cancelling" ? previews : [],
    progress: phase === "done" ? 100 : job.progress,
  };
}
