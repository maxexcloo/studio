// The account's queue: its state, holds, failed jobs and the actions on them. Queue and job events
// keep every query here current; toggles also write the state Studio answers with at once.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, keys, queries } from "studio-web";
import type { StoreJob, StoreQueueState } from "studio-web/types";

/** Each retried job's outcome; an error names why Studio could not retry it. */
export type Outcomes = { error?: string; id: number }[] | null;

export function useQueue() {
  const client = useQueryClient();
  const state = useQuery(queries.queue());
  const write = (next: StoreQueueState) => client.setQueryData(keys.queue, next);
  // A retry moves failed jobs back into the queue, so the failed list refetches.
  const refreshFailed = () => void client.invalidateQueries({ queryKey: keys.failedJobs });
  const pause = useMutation({
    mutationFn: (paused: boolean) => api.request("PUT /api/queue", { body: { paused } }),
    onSuccess: write,
  });
  /** Administrators hold every account's queue, such as before maintenance. */
  const hold = useMutation({
    mutationFn: (paused: boolean) => api.request("PUT /api/admin/queue", { body: { paused } }),
    onSuccess: write,
  });
  const retry = useMutation({
    mutationFn: (ids: number[]) => api.request("POST /api/queue/retry", { body: { ids } }),
    onSettled: refreshFailed,
  });
  const retryFailed = useMutation({
    mutationFn: () => api.request("POST /api/queue/retry-failed"),
    onSettled: refreshFailed,
  });
  const clearFailed = useMutation({ mutationFn: () => api.request("DELETE /api/queue/failed") });
  const cancelWaiting = useMutation({
    mutationFn: () => api.request("POST /api/queue/cancel-waiting"),
  });
  /** Holds or releases one group: the jobs submitted together, such as a comparison. */
  const holdGroup = useMutation({
    mutationFn: ({ group, held }: { group: number; held: boolean }) =>
      api.request(
        held ? "POST /api/queue/groups/{group}/pause" : "POST /api/queue/groups/{group}/resume",
        { params: { group: String(group) } },
      ),
    onSuccess: write,
  });
  return { cancelWaiting, clearFailed, hold, holdGroup, pause, retry, retryFailed, state };
}

export function useFailedJobs() {
  const list = useInfiniteQuery(queries.failedJobs());
  return { ...list, jobs: (list.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

/** Names a held group by a waiting run in it the feed has loaded, else by its number. */
export function groupLabel(group: number, jobs: StoreJob[]) {
  const job = jobs.find((each) => each.groupId === group);
  return job ? job.prompt || job.model : `Runs Submitted Together (${group})`;
}
