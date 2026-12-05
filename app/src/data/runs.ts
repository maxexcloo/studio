// Create's controls over runs still in the queue: their order, a group's runs submitted together,
// and stopping everything. Job and queue events bring each result back into the feed.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, keys } from "studio-web";

const group = (id: number) => ({ params: { group: String(id) } });

export function useRunControls() {
  const client = useQueryClient();
  const refreshFailed = () => void client.invalidateQueries({ queryKey: keys.failedJobs });
  /** Waiting runs start in queue-position order; a lower position starts sooner. */
  const move = useMutation({
    mutationFn: ({ id, position }: { id: number; position: number }) =>
      api.request("PATCH /api/jobs/{id}/position", {
        body: { position },
        params: { id: String(id) },
      }),
  });
  const cancelGroup = useMutation({
    mutationFn: (id: number) => api.request("POST /api/queue/groups/{group}/cancel", group(id)),
  });
  const retryGroup = useMutation({
    mutationFn: (id: number) =>
      api.request("POST /api/queue/groups/{group}/retry-failed", group(id)),
    onSettled: refreshFailed,
  });
  const clearGroup = useMutation({
    mutationFn: (id: number) => api.request("DELETE /api/queue/groups/{group}/failed", group(id)),
    onSettled: refreshFailed,
  });
  /** Stops every run: Studio cancels the waiting ones itself; running ones are named. */
  const stopAll = useMutation({
    mutationFn: async (running: number[]) => {
      await api.request("POST /api/queue/cancel-waiting");
      if (running.length) await api.request("POST /api/queue/cancel", { body: { ids: running } });
    },
  });
  return { cancelGroup, clearGroup, move, retryGroup, stopAll };
}
