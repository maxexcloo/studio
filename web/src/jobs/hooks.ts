import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Previews } from "../cache/jobs.ts";
import { cancelMutation, submitMutation } from "../cache/mutations.ts";
import { keys, queries } from "../cache/queries.ts";
import { feedEntry } from "./lifecycle.ts";

/** Partial images arrive only as events, so this query never fetches anything. */
export function usePreviews() {
  return (
    useQuery<Previews>({ queryFn: () => ({}), queryKey: keys.previews, staleTime: Infinity })
      .data ?? {}
  );
}

export function useJob(id: number) {
  const job = useQuery(queries.job(id));
  const previews = usePreviews();
  return { ...job, entry: job.data && feedEntry(job.data, previews[id]) };
}

export function useSubmitJob() {
  return useMutation(submitMutation(useQueryClient()));
}

export function useCancelJob() {
  return useMutation(cancelMutation(useQueryClient()));
}
