import type { JSX } from "@solidjs/web";
import { useQueries } from "@tanstack/solid-query";
import { createContext, createMemo, createSignal, useContext } from "solid-js";

import type { StoreJob } from "../../api/types.gen";
import { queries } from "../../data/core";
import { useQueueJobs } from "../../queries/jobs";

type Jobs = { find: (id: number) => StoreJob | undefined; add: (id: number) => void };
const ThreadJobs = createContext<Jobs>();

/**
 * Every run a thread's calls queued, as they stand, looked up once for the thread rather than per
 * call; the queue's copy carries a run's place in line. Runs queued from a result join it.
 */
export function ThreadJobsProvider(props: { ids: number[]; children: JSX.Element }) {
  const [added, setAdded] = createSignal<number[]>([]);
  const ids = createMemo(() => [...new Set([...props.ids, ...added()])]);
  const queue = useQueueJobs((list) => {
    const wanted = new Set(ids());
    return list.filter((x) => wanted.has(x.id));
  });
  const fetched = useQueries(() => ({ queries: ids().map((id) => queries.job(id)) }));
  const byId = createMemo(() => {
    const map = new Map<number, StoreJob>();
    ids().forEach((id, i) => {
      const job =
        (queue.isSuccess ? queue.data?.find((x) => x.id === id) : undefined) ??
        (fetched[i]?.isSuccess ? fetched[i]!.data : undefined);
      if (job) map.set(id, job);
    });
    return map;
  });
  const jobs: Jobs = {
    find: (id) => byId().get(id),
    add: (id) => setAdded((a) => [...a, id]),
  };
  return <ThreadJobs value={jobs}>{props.children}</ThreadJobs>;
}

export const useThreadJobs = () => useContext(ThreadJobs)!;

/** Runs as they stand, from the thread's lookup. */
export function useJobs(ids: () => number[]) {
  const jobs = useContext(ThreadJobs)!;
  return () => ids().map(jobs.find);
}
