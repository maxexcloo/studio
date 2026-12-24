import { hashKey, type QueryClient } from "@tanstack/query-core";

import type { StoreJob, StoreQueueState, StudioEventMap } from "../../api/types.gen.ts";
import { patch, queriesUnder } from "./lists.ts";
import { keys, queueStatuses } from "./queries.ts";

export type Preview = { index: number; step: number; url: string };

export const finished = (job: StoreJob) => ["cancelled", "done", "failed"].includes(job.status);

/** Records a job state unless the cache already holds a later one (responses can trail events). */
export function upsertJob(client: QueryClient, job: StoreJob) {
  const known = cachedJob(client, job.id);
  if (known && known.updatedAt > job.updatedAt) return;
  // Kept even when nothing shows the job, so a slower, older copy (a submit's answer arriving
  // after the job's events) is recognised as stale.
  client.setQueryData(keys.job(job.id), job);
  // In place, so every other job keeps its cached copy and observers see only this one change.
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
    if (held && (held.id < job.id || (held.id === job.id && held.updatedAt <= job.updatedAt)))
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

/** The newest cached copy of a job: its own, or the one a refetched queue holds. */
export function cachedJob(client: QueryClient, id: number) {
  return [
    client.getQueryData<StoreJob>(keys.job(id)),
    client.getQueryData<StoreJob[]>(keys.queueJobs)?.find((job) => job.id === id),
  ].reduce<StoreJob | undefined>(
    (newest, copy) => (copy && (!newest || copy.updatedAt > newest.updatedAt) ? copy : newest),
    undefined,
  );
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
