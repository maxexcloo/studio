// The queue's actions. Job and queue events bring every result back into the cache; holds also
// write the state Studio answers with at once.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, keys } from "studio-web";
import type { StoreJob, StoreQueueState, StudioResponse } from "studio-web/types";

import { failure } from "../../ui/notify";
import { jobTitle } from "./queueModel";

const group = (id: number) => ({ params: { group: String(id) } });
type Outcomes = StudioResponse<"POST /api/queue/retry-failed">;

/** Each job Studio refused to retry, named by its title. */
function reportRefusals(client: ReturnType<typeof useQueryClient>, outcomes: Outcomes) {
  const listed = client.getQueryData<StoreJob[]>(keys.queueJobs) ?? [];
  for (const { error, id } of outcomes ?? []) {
    if (!error) continue;
    const job = listed.find((each) => each.id === id);
    failure(new Error(job ? `${jobTitle(job)}. ${error}` : error));
  }
}

export function useQueueControls() {
  const client = useQueryClient();
  const write = (state: StoreQueueState) => client.setQueryData(keys.queue, state);
  const refused = (outcomes: Outcomes) => reportRefusals(client, outcomes);
  return {
    /** The account's own pause. */
    pause: useMutation({
      mutationFn: (paused: boolean) => api.request("PUT /api/queue", { body: { paused } }),
      onSuccess: write,
    }),
    /** An administrator's hold on every account's waiting work. */
    hold: useMutation({
      mutationFn: (paused: boolean) => api.request("PUT /api/admin/queue", { body: { paused } }),
      onSuccess: write,
    }),
    holdGroup: useMutation({
      mutationFn: ({ id, held }: { id: number; held: boolean }) =>
        api.request(
          held ? "POST /api/queue/groups/{group}/pause" : "POST /api/queue/groups/{group}/resume",
          group(id),
        ),
      onSuccess: write,
    }),
    stopGroup: useMutation({
      mutationFn: ({ id, waitingOnly }: { id: number; waitingOnly: boolean }) =>
        api.request(
          waitingOnly
            ? "POST /api/queue/groups/{group}/cancel-waiting"
            : "POST /api/queue/groups/{group}/cancel",
          group(id),
        ),
    }),
    retryGroup: useMutation({
      mutationFn: (id: number) =>
        api.request("POST /api/queue/groups/{group}/retry-failed", group(id)),
      onSuccess: refused,
    }),
    clearGroup: useMutation({
      mutationFn: (id: number) => api.request("DELETE /api/queue/groups/{group}/failed", group(id)),
    }),
    retry: useMutation({
      mutationFn: (id: number) =>
        api.request("POST /api/jobs/{id}/retry", { params: { id: String(id) } }),
    }),
    retryFailed: useMutation({
      mutationFn: () => api.request("POST /api/queue/retry-failed"),
      onSuccess: refused,
    }),
    clearFailed: useMutation({ mutationFn: () => api.request("DELETE /api/queue/failed") }),
    /** Stops the named jobs, waiting or running. */
    stopAll: useMutation({
      mutationFn: (ids: number[]) => api.request("POST /api/queue/cancel", { body: { ids } }),
    }),
    /** Waiting work starts in position order; a lower position starts sooner. */
    move: useMutation({
      mutationFn: (moves: { id: number; position: number }[]) =>
        Promise.all(
          moves.map(({ id, position }) =>
            api.request("PATCH /api/jobs/{id}/position", {
              body: { position },
              params: { id: String(id) },
            }),
          ),
        ),
    }),
  };
}

export type QueueControls = ReturnType<typeof useQueueControls>;
