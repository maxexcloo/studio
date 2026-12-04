import type { QueryClient } from "@tanstack/react-query";

import type { StudioSession } from "../../../../shared/queue";
import { post } from "../../api";
import type { QueueJob } from "../../types";
import { queueQuery } from "./Queue";

export async function createGenerationSession() {
  const { session } = await post<{ session: StudioSession }>("/api/sessions");
  return session.id;
}

export async function submitGeneration(client: QueryClient, sessionId: string, payload: unknown) {
  const { jobId, job } = await post<{ jobId: string; job?: QueueJob }>(
    `/api/sessions/${sessionId}/generations`,
    payload,
  );
  // Show accepted jobs immediately while polling follows their progress.
  if (job)
    client.setQueryData(queueQuery.queryKey, (queue) =>
      queue ? { ...queue, jobs: [...queue.jobs, job] } : queue,
    );
  return jobId;
}
