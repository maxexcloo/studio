import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { queries } from "studio-web";

/** Why a result's verdicts wait while a new version of it is made. */
export const versionPendingReason = "Waiting for the new version";

const making = ["queued", "running", "cancelling"];

/**
 * The results a new version (Edit, Recreate, Run Again, Animate, Upscale) is still being made of:
 * their Like, Dislike and the deck's verdicts wait for it rather than judge the old version.
 */
export function usePendingVersions() {
  const jobs = useQuery(queries.queueJobs()).data;
  return useMemo(
    () =>
      new Set(
        (jobs ?? []).flatMap((job) =>
          job.parentId !== undefined && making.includes(job.status) ? [job.parentId] : [],
        ),
      ),
    [jobs],
  );
}

/** Whether a new version of the result is still being made. */
export function useVersionPending(id: number | undefined) {
  const pending = usePendingVersions();
  return id !== undefined && pending.has(id);
}
