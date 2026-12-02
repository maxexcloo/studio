import { queryOptions } from "@tanstack/react-query";

import {
  type BenchmarkStatus,
  type RuntimeQueueStatus,
  activeBenchmark,
} from "../../../../shared/runtime";
import { api } from "../../api";

export const benchmarksQuery = queryOptions({
  queryKey: ["runtime-benchmarks"],
  queryFn: () => api<BenchmarkStatus>("/api/runtime/benchmarks"),
  refetchInterval: (query) => (query.state.data?.runs.some(activeBenchmark) ? 10000 : false),
});

export const runtimeQueueQuery = queryOptions({
  queryKey: ["runtime-queue"],
  queryFn: () => api<RuntimeQueueStatus>("/api/runtime/queue"),
  refetchInterval: ({ state }) =>
    Object.values(state.data?.workloads ?? {}).some(({ jobs, queued }) => jobs.length || queued)
      ? 2000
      : 15000,
});
