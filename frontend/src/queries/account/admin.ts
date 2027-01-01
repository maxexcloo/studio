// What administrators read and hold for every account, in Settings and in the Library or Activity too.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type { StoreQueueState } from "../../api/types.gen";
import { keys, queries } from "../../data/cache/queries";
import { settingsQueries } from "../../data/cache/settings";
import { optimistic } from "../client/client";
import { patchCached } from "./settings";

export const useAdmin = () => useQuery(() => queries.admin());
/** Results by model and day over `days`, for one account's ID or everyone's (empty owner). */
export const useUsage = (days: () => number, owner: () => string = () => "") =>
  useQuery(() => ({
    ...settingsQueries.usage(owner() ? Number(owner()) : undefined, days()),
    select: (usage) => usage ?? [],
  }));

/** Benchmark results, reread while one runs so its result appears. */
export const useBenchmarks = () =>
  useQuery(() => ({
    ...settingsQueries.benchmarks(),
    refetchInterval: (query) =>
      query.state.data?.runner.runs?.some((r) => r.status === "queued" || r.status === "running")
        ? 5_000
        : false,
  }));

/** A hold on every account's work; the queue cache keeps its counts and takes the new hold. */
const holding =
  (field: "dreamHeld" | "held", request: (paused: boolean) => Promise<unknown>) => () => {
    const hold = useMutation(() => ({ mutationFn: request }));
    return {
      mutate: optimistic(
        hold,
        (paused: boolean) =>
          patchCached<StoreQueueState>(keys.queue, (q) => ({ ...q, [field]: paused })).rollBack,
      ),
    };
  };
/** Holds every account's queue. */
export const useHoldQueue = holding("held", (paused) =>
  api.request("PUT /api/admin/queue", { body: { paused } }),
);
/** Pauses or resumes Dream for every account, leaving each account's own pause of it as it is. */
export const useHoldDream = holding("dreamHeld", (paused) =>
  api.request("PUT /api/admin/queue/dream", { body: { paused } }),
);
