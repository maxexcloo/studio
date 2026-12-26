// Jobs read by ID, each as it stands now: a chat's cards and a character's pictures follow theirs here.
import { createMemo } from "solid-js";

import { api } from "../api/client";
import type { StoreJob } from "../api/types.gen";
import { cachedJob, keys, queries, upsertJob } from "../data/core";
import { queryClient, shared } from "./client";
import { newest } from "./lineage";
import { useObserved } from "./observed";

const CHUNK = 100;
// A failed job may yet run again, by itself or by Retry in Activity, as a new job that names it.
const settled = (job: StoreJob) => job.status === "done" || job.status === "cancelled";
// A job event reaches every reader; one whose own jobs didn't change stays as it was.
export const same = <T>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Coalesces concurrent card fetches mounted in the same frame into 100-ID requests. */
type JobBatch = { ids: Set<number>; waiters: (() => void)[]; failed: ((err: unknown) => void)[] };
let pendingJobs: JobBatch | undefined;

function requestJobs(ids: number[]): Promise<void> {
  if (!ids.length) return Promise.resolve();
  if (!pendingJobs) {
    const batch: JobBatch = { ids: new Set(), waiters: [], failed: [] };
    pendingJobs = batch;
    queueMicrotask(() => {
      pendingJobs = undefined;
      const all = [...batch.ids];
      void (async () => {
        for (let i = 0; i < all.length; i += CHUNK) {
          const part = all.slice(i, i + CHUNK);
          const page = await api.request("GET /api/jobs", {
            query: { id: part.map(String) },
          });
          for (const job of page.items ?? []) upsertJob(queryClient, job);
          for (const [id, job] of newest(page.items ?? [])) {
            const latest = cachedJob(queryClient, job.id) ?? job;
            if (id !== latest.id) queryClient.setQueryData(keys.job(id), latest);
          }
        }
      })().then(
        () => batch.waiters.forEach((resolve) => resolve()),
        (err) => batch.failed.forEach((reject) => reject(err)),
      );
    });
  }
  const batch = pendingJobs;
  for (const id of ids) batch.ids.add(id);
  return new Promise<void>((resolve, reject) => {
    batch.waiters.push(resolve);
    batch.failed.push(reject);
  });
}

/** Each asked job as it stands now, by the ID asked for: its newest retry where it ran again. */
async function fetchJobsBatch(ids: number[]) {
  const out: Record<number, StoreJob> = {};
  const missing: number[] = [];
  for (const id of ids) {
    const known = cachedJob(queryClient, id);
    const invalidated = queryClient.getQueryState(keys.job(id))?.isInvalidated;
    if (known && settled(known) && !invalidated) out[id] = known;
    else missing.push(id);
  }
  await requestJobs(missing);
  for (const id of missing) {
    const found = cachedJob(queryClient, id);
    if (found) out[id] = found;
  }
  return out;
}

/** The queue's jobs by the ID each first ran under, read once for every card. */
const queued = shared(() => {
  const queue = useObserved(() => queries.queueJobs());
  return createMemo(() => newest(queue.isSuccess ? queue.data : []));
});

/** Each asked job as it stands now: read in batches, then followed through the queue and the cache. */
export function useJobs(ids: () => number[]) {
  const unique = createMemo(() => [...new Set(ids())], { equals: same });
  const batch = useObserved(() => {
    const initial = unique();
    return {
      queryKey: [...keys.jobBatches, ...initial],
      enabled: initial.length > 0,
      queryFn: () => fetchJobsBatch(initial),
    };
  });
  const resolved = createMemo(
    () => {
      const list = ids();
      if (!list.length) return [];
      const loaded = batch.isSuccess ? batch.data : undefined;
      // Historical cards whose jobs are all settled never subscribe to queueJobs ticks.
      const allSettled =
        loaded !== undefined && list.every((id) => loaded[id] && settled(loaded[id]!));
      if (allSettled) return list.map((id) => cachedJob(queryClient, loaded[id]!.id) ?? loaded[id]);
      const live = queued()();
      return list.map((id) => {
        const known = [live.get(id), loaded?.[id]].filter((j) => !!j);
        const now = known.reduce<StoreJob | undefined>(
          (a, b) => (a && a.id > b.id ? a : b),
          undefined,
        );
        // The cache holds its latest state once it has left the queue's list.
        return cachedJob(queryClient, now?.id ?? id) ?? now;
      });
    },
    { equals: same },
  );
  return {
    list: resolved,
    loading: () => unique().length > 0 && batch.isPending,
  };
}
