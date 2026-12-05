// The account's queue: its state, holds, failed jobs and the actions on them. Queue and job events
// keep every query here current; actions answer only with what the events will also bring.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { api, queries } from "studio-web";

import { notify } from "@/ui/feedback";

type Outcomes = { error?: string; id: number }[] | null;

/** Names the jobs Studio could not retry in one failure notice. */
function report(outcomes: Outcomes, total: number) {
  const failed = (outcomes ?? []).filter((outcome) => outcome.error);
  if (failed.length === 0) return notify("Retrying", "success");
  const reasons = [...new Set(failed.map((outcome) => outcome.error))].join(" ");
  notify(`${failed.length} of ${total} not retried. ${reasons}`, "warning");
}

export function useQueue() {
  const state = useQuery(queries.queue());
  const pause = useMutation({
    mutationFn: (paused: boolean) => api.request("PUT /api/queue", { body: { paused } }),
  });
  /** Administrators hold every account's queue, such as before maintenance. */
  const hold = useMutation({
    mutationFn: (paused: boolean) => api.request("PUT /api/admin/queue", { body: { paused } }),
  });
  const retry = useMutation({
    mutationFn: (ids: number[]) => api.request("POST /api/queue/retry", { body: { ids } }),
    onSuccess: (outcomes, ids) => report(outcomes, ids.length),
  });
  const retryFailed = useMutation({
    mutationFn: () => api.request("POST /api/queue/retry-failed"),
    onSuccess: (outcomes) => report(outcomes, outcomes?.length ?? 0),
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
        {
          params: { group: String(group) },
        },
      ),
  });
  return { cancelWaiting, clearFailed, hold, holdGroup, pause, retry, retryFailed, state };
}

export function useFailedJobs(enabled = true) {
  const list = useInfiniteQuery({ ...queries.failedJobs(), enabled });
  return { ...list, jobs: (list.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}
