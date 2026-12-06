import { useQuery } from "@tanstack/react-query";
import { queries } from "studio-web";

/** Why a result's verdicts wait while a new version of it is made. */
export const versionPendingReason = "Waiting for the new version";

const making = ["queued", "running", "cancelling"];

/**
 * Whether a new version of the item (Edit, Recreate, Run Again, Animate, Upscale) is still being
 * made: its Like, Dislike and the deck's verdicts wait for it rather than judge the old version.
 */
export function useVersionPending(id: number | undefined) {
  const jobs = useQuery({ ...queries.queueJobs(), enabled: id !== undefined }).data;
  return (
    id !== undefined &&
    Boolean(jobs?.some((job) => job.parentId === id && making.includes(job.status)))
  );
}
