// Jobs read by ID, each as it stands now: a chat's cards and a character's pictures follow theirs here.
import { createMemo } from "solid-js";

import { api } from "../../api/client";
import type { StoreJob } from "../../api/types.gen";
import { keys } from "../../data/cache/queries";
import { cachedJob, upsertJob } from "../../data/items/jobs";
import { batched } from "../client/batch";
import { queryClient, shared } from "../client/client";
import { useObserved } from "../client/observed";
import { useQueueJobs } from "./jobs";
import { newest } from "./lineage";

// A failed job may yet run again, by itself or by Retry in Activity, as a new job that names it.
const settled = (job: StoreJob) => job.status === "done" || job.status === "cancelled";
// A job event reaches every reader; one whose own jobs didn't change stays as it was.
export const same = <T>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

const requestJobs = batched(async (id) => {
  const page = await api.request("GET /api/jobs", { query: { id } });
  for (const job of page.items ?? []) upsertJob(queryClient, job);
  for (const [first, job] of newest(page.items ?? [])) {
    const latest = cachedJob(queryClient, job.id) ?? job;
    if (first !== latest.id) queryClient.setQueryData(keys.job(first), latest);
  }
});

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
  const queue = useQueueJobs();
  return createMemo(() => newest(queue.isSuccess ? (queue.data ?? []) : []));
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
