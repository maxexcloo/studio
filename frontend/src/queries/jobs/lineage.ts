import type { StoreJob } from "../../api/types.gen";

/**
 * Each job as it stands now, by the ID it first ran under: a job that failed and ran again does so
 * as a new job naming the first, so a card that asked for the first shows its newest retry.
 */
export function newest(jobs: StoreJob[]) {
  const out = new Map<number, StoreJob>();
  for (const job of jobs) {
    const first = job.retryOf ?? job.id;
    if (!out.has(first) || out.get(first)!.id < job.id) out.set(first, job);
  }
  return out;
}
