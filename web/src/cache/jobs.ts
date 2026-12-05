import type { QueryClient } from "@tanstack/react-query";

import type { StoreJob, StoreQueueState, StudioEventMap } from "../api/types.gen.ts";
import { contains, find, insert, patch, remove, replace, type Pages } from "./lists.ts";
import { keys, queueStatuses } from "./queries.ts";

export type Preview = { index: number; step: number; url: string };
/** The latest partial image of each output, by job ID, in output order. */
export type Previews = Record<number, Preview[]>;

export const finished = (job: StoreJob) => ["cancelled", "done", "failed"].includes(job.status);

/** Unsubmitted placeholders (negative IDs) lead, newest first; then jobs, newest first. */
const rank = (job: StoreJob) => (job.id < 0 ? 2 ** 52 - job.id : job.id);
const newer = (a: StoreJob, b: StoreJob) => rank(a) > rank(b);

/** Records a job state unless the cache already holds a later one (responses can trail events). */
export function upsertJob(client: QueryClient, job: StoreJob) {
  const known = cachedJob(client, job.id);
  if (known && known.updatedAt > job.updatedAt) return;
  // Kept even when nothing shows the job, so a slower, older copy (a submit's answer arriving
  // after the job's events) is recognised as stale.
  client.setQueryData(keys.job(job.id), job);
  patch<Pages<StoreJob>>(client, keys.jobs, (pages) =>
    contains(pages, job.id) ? replace(pages, job) : insert(pages, job, newer),
  );
  patch<StoreJob[]>(client, keys.queueJobs, (list) => {
    const others = list.filter((each) => each.id !== job.id);
    return queueStatuses.includes(job.status) ? [job, ...others] : others;
  });
  if (finished(job)) dropPreview(client, job.id);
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

export function removeJob(client: QueryClient, id: number) {
  patch<Pages<StoreJob>>(client, keys.jobs, (pages) => remove(pages, id));
}

/** The newest cached copy of a job: its own, or one a refetched list holds. */
export function cachedJob(client: QueryClient, id: number) {
  return [
    client.getQueryData<StoreJob>(keys.job(id)),
    find(client.getQueryData<Pages<StoreJob>>(keys.jobs), id),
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
  client.setQueryData<Previews>(keys.previews, (previews) => {
    const others = (previews?.[id] ?? []).filter((preview) => preview.index !== partial.index);
    const outputs = [...others, { ...partial, url }].sort((a, b) => a.index - b.index);
    return { ...previews, [id]: outputs };
  });
}

function dropPreview(client: QueryClient, id: number) {
  const previews = client.getQueryData<Previews>(keys.previews);
  if (!previews?.[id]) return;
  const { [id]: _, ...rest } = previews;
  client.setQueryData(keys.previews, rest);
}
