// Activity's status, kept out of the full panel's model so the top bar stays small.
import { createSignal } from "solid-js";

import type { StoreJob, StoreQueueState } from "../../api/types.gen";
import { onAccountReset } from "../../lib/saved/account-reset";

/** The job `openActivity` brings into view, listed however far down it is. */
export const [wantedJob, setWantedJob] = createSignal<number | undefined>(undefined, {
  ownedWrite: true,
});

onAccountReset(() => void setWantedJob(undefined));

/** A failure older than a day stops showing in the gallery and on the queue button; the queue's list keeps it. */
export const stale = (j: StoreJob) =>
  j.status === "failed" && Date.now() - j.updatedAt > 86_400_000;

/** "Paused · Generating · 2 Waiting · 1 Failed", a pause being the account's or an administrator's. */
export function summary(state: StoreQueueState | undefined, jobs: StoreJob[], unwell = false) {
  const waiting = jobs.filter((j) => j.status === "queued").length,
    failed = jobs.filter((j) => j.status === "failed").length;
  return (
    [
      (state?.paused || state?.held) && "Paused",
      jobs.some((j) => j.status === "running") && "Generating",
      waiting && `${waiting} Waiting`,
      failed && `${failed} Failed`,
    ]
      .filter(Boolean)
      .join(" · ") || (unwell ? "Unavailable" : "No Activity")
  );
}

/** Service states that mean a service is not serving. */
export const UNHEALTHY = ["failed", "offline"];
