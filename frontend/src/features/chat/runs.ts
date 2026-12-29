import type { StoreJob } from "../../api/types.gen";

/** What of a card's jobs its controls act on: what waits, what runs, and what failed and Activity still lists. */
export function cardWork(jobs: (StoreJob | undefined)[], queue: Pick<StoreJob, "id">[]) {
  const listed = new Set(queue.map((job) => job.id));
  const own = jobs.filter((job): job is StoreJob => !!job);
  return {
    waiting: own.filter((job) => job.status === "queued"),
    running: own.filter((job) => job.status === "running"),
    failed: own.filter((job) => job.status === "failed" && listed.has(job.id)),
  };
}

/**
 * How to act on some of a card's jobs: whole runs where `jobs` are all of a run that acting on it
 * whole `reaches`, by status, and the rest job by job, as all that one reply asks for is one run
 * however many cards it takes.
 */
export function byRun(jobs: StoreJob[], queue: StoreJob[], reaches: string[]) {
  const own = new Set(jobs.map((job) => job.id));
  const elsewhere = new Set(
    queue
      .filter((job) => !own.has(job.id) && reaches.includes(job.status))
      .map((job) => job.groupId),
  );
  return {
    runs: [...new Set(jobs.map((job) => job.groupId))].filter((run) => !elsewhere.has(run)),
    // Waiting jobs first, so none starts in the place a stopped one frees.
    jobs: jobs
      .filter((job) => elsewhere.has(job.groupId))
      .toSorted((a, b) => Number(a.status === "running") - Number(b.status === "running")),
  };
}

/**
 * A call's jobs, by their place in it, in the groups its card shows them in: by the subject (set)
 * each joins and the model that makes it, in the order they first come.
 */
export function jobGroups(jobs: (Pick<StoreJob, "model" | "setId"> | undefined)[]) {
  const by = new Map<string, number[]>();
  jobs.forEach((job, i) => {
    const key = `${job?.setId ?? 0} ${job?.model ?? ""}`;
    const group = by.get(key);
    if (group) group.push(i);
    else by.set(key, [i]);
  });
  return [...by.values()];
}
