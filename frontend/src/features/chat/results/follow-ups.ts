import type { StoreJob } from "../../../api/types.gen";

/**
 * The jobs started from any of `items`, or from what those jobs made, in the order they join them.
 * `now` is a job as it stands, since each is held as it was when it started.
 */
export function followUpsOf(
  items: Iterable<number>,
  started: StoreJob[],
  now: (job: StoreJob) => StoreJob,
) {
  const seen = new Set(items);
  const picked = new Set<number>();
  for (let added = true; added;) {
    added = false;
    for (const job of started) {
      if (picked.has(job.id) || !job.parentId || !seen.has(job.parentId)) continue;
      picked.add(job.id);
      added = true;
      const { results, status } = now(job);
      if (status === "done") for (const result of results ?? []) seen.add(result.id);
    }
  }
  return [...picked];
}
