// The queue: jobs that are waiting, running, stopping or failed, and the queue's state. Job events
// keep both current; finished jobs leave the list once their results are in the gallery.
import { useMutation, useQuery } from "@tanstack/solid-query";
import type { StoreJob, StudioRequest } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { onEvent } from "./events";
import { keys } from "./keys";

export const QUEUE_STATUSES = ["queued", "running", "cancelling", "failed"];

export const useQueueJobs = () =>
  useQuery(() => ({
    queryKey: keys.queueJobs,
    queryFn: async () =>
      (await api.request("GET /api/jobs", { query: { status: QUEUE_STATUSES.join(",") } })).items ??
      [],
  }));
export const useQueueState = () =>
  useQuery(() => ({ queryKey: keys.queue, queryFn: () => api.request("GET /api/queue") }));
/** Partial previews of the running job, by result index. */
export const usePreviews = () =>
  useQuery(() => ({ queryKey: keys.previews, queryFn: () => ({}) as Record<number, string> }));

function upsertJob(job: StoreJob) {
  queryClient.setQueryData<StoreJob[]>(keys.queueJobs, (list = []) => {
    const rest = list.filter((j) => j.id !== job.id);
    return QUEUE_STATUSES.includes(job.status) ? [...rest, job].sort((a, b) => a.id - b.id) : rest;
  });
  if (job.status !== "running") queryClient.setQueryData(keys.previews, {});
}
for (const type of [
  "job.queued",
  "job.progress",
  "job.done",
  "job.failed",
  "job.cancelled",
  "job.cancelling",
  "job.moved",
  "job.fallback",
] as const)
  onEvent(type, upsertJob);
onEvent("job.partial", ({ index, url }) =>
  queryClient.setQueryData<Record<number, string>>(keys.previews, (p = {}) => ({
    ...p,
    [index]: url,
  })),
);
onEvent("queue.state", (state) => queryClient.setQueryData(keys.queue, state));

const write =
  <T>(fn: (v: T) => Promise<unknown>) =>
  () =>
    useMutation(() => ({ mutationFn: fn }));
export const useSubmit = () =>
  useMutation(() => ({
    mutationFn: (job: StudioRequest<"POST /api/jobs">) =>
      api.request("POST /api/jobs", { body: job }),
    onSuccess: upsertJob,
  }));
export const useCancel = write((id: number) =>
  api.request("DELETE /api/jobs/{id}", { params: { id: String(id) } }),
);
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
export const useMove = write(({ id, position }: { id: number; position: number }) =>
  api.request("PATCH /api/jobs/{id}/position", { params: { id: String(id) }, body: { position } }),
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
