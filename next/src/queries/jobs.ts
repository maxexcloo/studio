// The queue: jobs that are waiting, running, stopping or failed, and the queue's state, from
// studio-web, whose sync keeps both current; finished jobs leave the list.
import { useMutation, useQuery } from "@tanstack/solid-query";
import { api } from "studio-web/client";
import { cancelMutation, keys, queries, submitMutation, type Previews } from "studio-web/core";

import { queryClient, withRollback } from "./client";

export const useQueueJobs = () => useQuery(() => queries.queueJobs());
export const useQueueState = () => useQuery(() => queries.queue());
/** A running job's latest partial image of each output, by output index; job events fill them in. */
export const usePreviews = () => {
  const previews = useQuery(() => ({ queryKey: keys.previews, queryFn: (): Previews => ({}) }));
  return (job: number): Record<number, string> =>
    Object.fromEntries((previews.data?.[job] ?? []).map((p) => [p.index, p.url]));
};

const write =
  <T>(fn: (v: T) => Promise<unknown>) =>
  () =>
    useMutation(() => ({ mutationFn: fn }));
export const useSubmit = () => useMutation(() => submitMutation(queryClient));
export const useCancel = () => useMutation(() => withRollback(cancelMutation(queryClient)));
export const useRetry = write((id: number) =>
  api.request("POST /api/jobs/{id}/retry", { params: { id: String(id) } }),
);
export const useRetryFailed = write(() => api.request("POST /api/queue/retry-failed"));
export const useClearFailed = write(() => api.request("DELETE /api/queue/failed"));
export const useStopAll = write((ids: number[]) =>
  api.request("POST /api/queue/cancel", { body: { ids } }),
);
export const usePauseQueue = write((paused: boolean) =>
  api.request("PUT /api/queue", { body: { paused } }),
);
export const usePauseGroup = write(({ group, paused }: { group: number; paused: boolean }) =>
  paused
    ? api.request("POST /api/queue/groups/{group}/pause", { params: { group: String(group) } })
    : api.request("POST /api/queue/groups/{group}/resume", { params: { group: String(group) } }),
);
export const useMove = write((moves: { id: number; position: number }[]) =>
  Promise.all(
    moves.map(({ id, position }) =>
      api.request("PATCH /api/jobs/{id}/position", {
        params: { id: String(id) },
        body: { position },
      }),
    ),
  ),
);
const group = (
  route:
    | "POST /api/queue/groups/{group}/cancel"
    | "POST /api/queue/groups/{group}/cancel-waiting"
    | "POST /api/queue/groups/{group}/retry-failed"
    | "DELETE /api/queue/groups/{group}/failed",
) => write((id: number) => api.request(route, { params: { group: String(id) } }));
export const useGroupStop = group("POST /api/queue/groups/{group}/cancel");
export const useGroupCancelWaiting = group("POST /api/queue/groups/{group}/cancel-waiting");
export const useGroupRetryFailed = group("POST /api/queue/groups/{group}/retry-failed");
export const useGroupClearFailed = group("DELETE /api/queue/groups/{group}/failed");
