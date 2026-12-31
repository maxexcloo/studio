// What Studio says of a draft before it is sent: its estimate, and whether it would be refused.
import { useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { StudioRequest } from "../../../api/types.gen";
import { composerKeys } from "../../../data/prompts/composer";

type Job = StudioRequest<"POST /api/jobs/check">;

/** The prompts leave the key, so typing doesn't refetch; the estimate comes from the model's recent runs. */
export const useEstimate = (job: () => Job) =>
  useQuery(() => ({
    queryKey: composerKeys.estimate({
      ...job(),
      request: { ...job().request, prompt: "", negative: undefined },
    }),
    // Studio rejects a draft without a prompt, so there is nothing to estimate until one is typed.
    enabled: !!job().request.prompt?.trim(),
    // An estimate is optional, so a rejected draft simply has none.
    queryFn: () =>
      api
        .request("POST /api/estimate", { body: job() })
        .catch((): { seconds?: number; wait?: number; credits?: number } => ({})),
    placeholderData: (previous) => previous,
  }));

export const checkJob = (job: Job) => api.request("POST /api/jobs/check", { body: job });
