// The queue: jobs that are waiting, running, stopping or failed, and the queue's state, from
// the data layer, whose sync keeps both current; finished jobs leave the list.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { QueueRetryOutcome, StoreJob, StudioRequest } from "../api/types.gen";
import { cancelMutation, keys, queries, submitMutation, type Preview } from "../data/core";
import { queryClient, reportError, useRollback } from "./client";
import { useObserved } from "./observed";

/** The queue's jobs, or what select takes from them, so a reader of a few jobs settles only those. */
export const useQueueJobs = <T = StoreJob[]>(
  select?: (jobs: StoreJob[]) => T,
  enabled?: () => boolean,
) =>
  useQuery(() => {
    const on = enabled ? enabled() : true;
    const base = queries.queueJobs();
    const pick = select ?? ((jobs: StoreJob[]) => jobs as T);
    // Solid Query v6 still notifies cache subscribers on disabled queries sharing the same queryKey,
    // so disabled callers switch to an idle key with immediate initialData (never suspending transitions).
    if (!on)
      return {
        ...base,
        queryKey: ["queue-jobs", "idle"] as unknown as typeof base.queryKey,
        queryFn: () => [] as StoreJob[],
        initialData: [] as StoreJob[],
        enabled: false,
        select: pick,
      };
    return { ...base, enabled: true, select: pick };
  });
export const useQueueState = () => useQuery(() => queries.queue());
/** A running job's latest partial image of each output, by output index; job events fill them in. */
export const usePreviews = (job: () => number, enabled?: () => boolean) => {
  const previews = useObserved(() => {
    const on = enabled ? enabled() : true;
    const id = job();
    return {
      queryKey: on && id ? keys.previews(id) : (["previews", "idle"] as const),
      queryFn: (): Preview[] => [],
      enabled: on && !!id,
      initialData: [] as Preview[],
    };
  });
  return (): Record<number, string> =>
    Object.fromEntries((previews.data ?? []).map((p) => [p.index, p.url]));
};

const write =
  <T>(fn: (v: T) => Promise<unknown>) =>
  () =>
    useMutation(() => ({ mutationFn: fn }));
/** The queued job a submit stands in for until Studio answers, so the tile and queue row show at once. */
const queued = ({ kind, model, provider, request }: StudioRequest<"POST /api/jobs">): StoreJob => {
  const [w, h] = (request.size ?? "").split("x");
  const now = Date.now();
  return {
    createdAt: now,
    groupId: 0,
    id: -now,
    kind,
    model,
    origin: "studio",
    progress: 0,
    prompt: request.prompt,
    provider: provider ?? "radiance",
    requestSummary: {
      aspectRatio: w && h ? `${w}:${h}` : undefined,
      count: request.count ?? undefined,
    },
    results: null,
    retryable: false,
    status: "queued",
    updatedAt: now,
  };
};
const drop = (id: number) =>
  queryClient.setQueryData<StoreJob[]>(keys.queueJobs, (list) =>
    list?.filter((each) => each.id !== id),
  );
export const useSubmit = () =>
  useMutation(() => {
    const base = submitMutation(queryClient);
    return {
      ...base,
      mutationFn: async (
        job: StudioRequest<"POST /api/jobs">,
        context: Parameters<NonNullable<typeof base.mutationFn>>[1],
      ) => {
        const stand = queued(job);
        queryClient.setQueryData<StoreJob[]>(keys.queueJobs, (list) => list && [stand, ...list]);
        // The answer joins through onSuccess, which skips it once the job's events have moved on.
        try {
          return await base.mutationFn!(job, context);
        } finally {
          drop(stand.id);
        }
      },
    };
  });
export const useCancel = () => useRollback(cancelMutation(queryClient));
export const useRetry = write((id: number) =>
  api.request("POST /api/jobs/{id}/retry", { params: { id: String(id) } }),
);
/** Makes a failed cloud video again on the local video model. */
export const useRunLocally = write((id: number) =>
  api.request("POST /api/jobs/{id}/local", { params: { id: String(id) } }),
);
/** Makes a job that ran out of memory again at a smaller size. */
export const useRetrySmaller = write((id: number) =>
  api.request("POST /api/jobs/{id}/smaller", { params: { id: String(id) } }),
);
/** A job Studio refused to retry stays failed, so its reason shows. */
const refusals = (outcomes: QueueRetryOutcome[] | null) => {
  const refused = outcomes?.find((o) => o.error);
  if (refused) reportError(refused.error);
};
export const useRetryFailed = write(() =>
  api.request("POST /api/queue/retry-failed").then(refusals),
);
export const useClearFailed = write(() => api.request("DELETE /api/queue/failed"));
export const useStopAll = write(() => api.request("POST /api/queue/cancel"));
export const usePauseQueue = write((paused: boolean) =>
  api.request("PUT /api/queue", { body: { paused } }),
);
/** Pauses or resumes a run, or only one model's jobs there. */
export const usePauseGroup = write(
  ({ group, model, paused }: { group: number; model?: string; paused: boolean }) =>
    api.request(
      paused ? "POST /api/queue/groups/{group}/pause" : "POST /api/queue/groups/{group}/resume",
      { params: { group: String(group) }, query: { model } },
    ),
);
export const useMove = write((body: { ids: number[]; position: number }) =>
  api.request("PATCH /api/queue/position", { body }),
);
export const useSetSpeed = write(({ group, speed }: { group: number; speed: string }) =>
  api.request("PUT /api/queue/groups/{group}/speed", {
    params: { group: String(group) },
    body: { speed },
  }),
);
const group = (
  route:
    | "POST /api/queue/groups/{group}/cancel"
    | "POST /api/queue/groups/{group}/cancel-waiting"
    | "DELETE /api/queue/groups/{group}/failed",
) => write((id: number) => api.request(route, { params: { group: String(id) } }));
export const useGroupStop = group("POST /api/queue/groups/{group}/cancel");
export const useGroupCancelWaiting = group("POST /api/queue/groups/{group}/cancel-waiting");
export const useGroupRetryFailed = write((id: number) =>
  api
    .request("POST /api/queue/groups/{group}/retry-failed", { params: { group: String(id) } })
    .then(refusals),
);
/** Runs a run's held models again, on the closest working model when `other` is set. */
export const useGroupRetryHeld = write(({ group, other }: { group: number; other: boolean }) =>
  api
    .request("POST /api/queue/groups/{group}/retry-held", {
      params: { group: String(group) },
      body: { switch: other },
    })
    .then(refusals),
);
export const useGroupClearFailed = group("DELETE /api/queue/groups/{group}/failed");
