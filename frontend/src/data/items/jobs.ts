import { hashKey, type QueryClient } from "@tanstack/query-core";

import type { StoreJob, StoreQueueState, StudioEventMap } from "../../api/types.gen.ts";
import { dropProgress, liveJob, noteProgress } from "../cache/job-progress.ts";
import { invalidate, patch, queriesUnder } from "../cache/lists.ts";
import { keys, queueStatuses } from "../cache/queries.ts";
import { sameBut } from "../cache/share.ts";

export type Preview = { index: number; step: number; url: string };

export const finished = (job: StoreJob) => ["cancelled", "done", "failed"].includes(job.status);

/** What a save of a running job alone changes, which readers take from its steps (job-progress.ts). */
const STEPPED = new Set(["phase", "progress", "updatedAt"]);

/** Records a job state unless the cache already holds a later one (responses can trail events). */
export function upsertJob(client: QueryClient, job: StoreJob) {
  const known = cachedJob(client, job.id);
  if (known && known.updatedAt > job.updatedAt) return;
  // Kept even when nothing shows the job, so a slower, older copy (a submit's answer arriving
  // after the job's events) is recognised as stale.
  client.setQueryData(keys.job(job.id), job);
  if (finished(job)) dropProgress(job.id);
  else if (job.status !== "queued")
    noteProgress(job.id, { at: job.updatedAt, phase: job.phase, progress: job.progress });
  // In place, so every other job keeps its cached copy and observers see only this one change. One
  // that only got further is left as it is, telling no reader of the list.
  const listed = client
    .getQueryData<StoreJob[]>(keys.queueJobs)
    ?.find((each) => each.id === job.id);
  if (!listed || !sameBut(listed, job, STEPPED))
    patch<StoreJob[]>(client, keys.queueJobs, (list) => {
      const at = list.findIndex((each) => each.id === job.id);
      if (!queueStatuses.includes(job.status)) return at < 0 ? list : list.toSpliced(at, 1);
      return at < 0 ? [job, ...list] : list.with(at, job);
    });
  // A read of several jobs is kept longer than this job's own entry, so it follows the job too.
  // Only the reads holding it are written: a write tells every reader, even of unchanged data.
  const first = job.retryOf ?? job.id;
  for (const query of queriesUnder(client, keys.jobBatches)) {
    const read = query.state.data as Record<number, StoreJob> | undefined;
    const held = read?.[first];
    if (
      held &&
      (held.id < job.id || (held.id === job.id && held.updatedAt <= job.updatedAt)) &&
      !sameBut(held, job, STEPPED)
    )
      client.setQueryData(query.queryKey, { ...read, [first]: job });
  }
  // By its hash: a search of the whole cache for each job a long chat reads was slow.
  const previews = finished(job) && client.getQueryCache().get(hashKey(keys.previews(job.id)));
  if (previews) client.getQueryCache().remove(previews);
}

/**
 * Whether the queue's cached jobs disagree with Studio's counts, such as after a retry archived
 * a failed job, which no job event reports.
 */
export function queueDrifted(client: QueryClient, state: StoreQueueState) {
  const list = client.getQueryData<StoreJob[]>(keys.queueJobs);
  if (!list) return false;
  const count = (...statuses: string[]) =>
    list.filter((job) => statuses.includes(job.status)).length;
  return (
    count("queued") !== state.queued ||
    count("running", "cancelling") !== state.running ||
    count("failed") !== state.failed
  );
}

/**
 * Records how far a running job is between saves. The queue's list and the job's own query stay as
 * they are: only what shows its progress follows it.
 */
export function stepJob(client: QueryClient, step: StudioEventMap["job.step"]) {
  const job = cachedJob(client, step.id);
  if (job?.status === "running")
    noteProgress(step.id, { at: job.updatedAt, phase: step.phase, progress: step.progress });
}

/**
 * Settles the failed jobs listed once some are cleared, which the event only counts: with none left
 * they leave the list as they are. Where only some went, which ones takes a read of the queue.
 */
export function settleFailed(client: QueryClient, left: number) {
  const list = client.getQueryData<StoreJob[]>(keys.queueJobs);
  const failed = list?.filter((job) => job.status === "failed").length ?? 0;
  if (failed === left) return;
  if (left) invalidate(client, { queryKey: keys.queueJobs });
  else
    patch<StoreJob[]>(client, keys.queueJobs, (jobs) =>
      jobs.filter((job) => job.status !== "failed"),
    );
}

/** The newest cached copy of a job: its own, or the one a refetched queue holds. */
export function cachedJob(client: QueryClient, id: number) {
  const newest = [
    client.getQueryData<StoreJob>(keys.job(id)),
    client.getQueryData<StoreJob[]>(keys.queueJobs)?.find((job) => job.id === id),
  ].reduce<StoreJob | undefined>(
    (newest, copy) => (copy && (!newest || copy.updatedAt > newest.updatedAt) ? copy : newest),
    undefined,
  );
  return newest && liveJob(newest);
}

/** Records a partial image. Each step reuses the preview URL, so the step makes it distinct. */
export function addPreview(client: QueryClient, partial: StudioEventMap["job.partial"]) {
  const id = Number(/\/api\/jobs\/(\d+)\/previews\//.exec(partial.url)?.[1]);
  if (!id) return;
  const url = `${partial.url}?step=${partial.step}`;
  client.setQueryData<Preview[]>(keys.previews(id), (previews) =>
    [
      ...(previews ?? []).filter((preview) => preview.index !== partial.index),
      { ...partial, url },
    ].sort((a, b) => a.index - b.index),
  );
}
