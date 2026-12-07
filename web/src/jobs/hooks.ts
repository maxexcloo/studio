import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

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

/** The feed: placeholders, then jobs newest first, each with its phase and media. */
export function useFeed() {
  const jobs = useInfiniteQuery(queries.jobs());
  const previews = usePreviews();
  const entries = (jobs.data?.pages ?? []).flatMap((page) =>
    (page.items ?? []).map((job) => feedEntry(job, previews[job.id])),
  );
  return { ...jobs, entries };
}

/** A job kept current by its events; no `id` holds the query. */
export function useJob(id: number | undefined) {
  const job = useQuery({ ...queries.job(id ?? 0), enabled: id !== undefined });
  const previews = usePreviews();
  return { ...job, entry: job.data && feedEntry(job.data, previews[id ?? 0]) };
}

export function useSubmitJob() {
  return useMutation(submitMutation(useQueryClient()));
}

export function useCancelJob() {
  return useMutation(cancelMutation(useQueryClient()));
}
