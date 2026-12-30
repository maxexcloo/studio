// What Administration's Monitoring pages read and do: jobs, cards, performance, benchmarks and Radiance.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { BenchmarkRequestInput } from "../../../api/types.gen";
import { keys } from "../../../data/cache/queries";
import { settingsKeys, settingsQueries } from "../../../data/cache/settings";
import { queryClient } from "../../../queries/client/client";

export const useAdminJobs = () =>
  useQuery(() => ({ ...settingsQueries.jobs(), select: (jobs) => jobs ?? [] }));

export const useCards = () => useQuery(() => settingsQueries.cards());

export const useAdminJobAction = () =>
  useMutation(() => ({
    mutationFn: (p: { action: "stop" | "retry" | "clear"; ids: number[] }) =>
      api.request("POST /api/admin/jobs", { body: p }),
    onSuccess: (jobs) => queryClient.setQueryData(settingsKeys.jobs, jobs),
  }));

export const usePausedModels = () =>
  useQuery(() => ({ ...settingsQueries.pausedModels(), select: (models) => models ?? [] }));

/** Resumes a model paused after repeated failures. */
export const useResumeModel = () =>
  useMutation(() => ({
    mutationFn: (model: string) =>
      api.request("DELETE /api/admin/paused-models", { body: { model } }),
    onSuccess: (models) => queryClient.setQueryData(settingsKeys.pausedModels, models),
  }));

/** Pauses or resumes Studio's dispatch to a Radiance service. */
export const useServiceAction = () =>
  useMutation(() => ({
    mutationFn: (p: { service: string; action: "pause" | "resume" }): Promise<unknown> => {
      const params = { service: p.service };
      switch (p.action) {
        case "pause":
          return api.request("POST /api/admin/services/{service}/pause", { params });
        case "resume":
          return api.request("POST /api/admin/services/{service}/resume", { params });
      }
    },
    onSettled: () => {
      for (const queryKey of [keys.services, settingsKeys.jobs])
        void queryClient.invalidateQueries({ queryKey });
    },
  }));

/** Parks or unloads a Radiance model, or cancels its load; the fleet event refreshes the models. */
export const useModelAction = () =>
  useMutation(() => ({
    mutationFn: (p: { name: string; action: "park" | "unload" }) =>
      api.request("POST /api/library/radiance/models/{name}/{action}", { params: p }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.services }),
  }));

export const usePerformance = (days: () => number) =>
  useQuery(() => settingsQueries.performance(days()));

/** Radiance's live fleet snapshot and recent /history series, refreshed every 5 s while visible. */
export const useRadianceHistory = (windowSeconds: () => number) =>
  useQuery(() => ({
    ...settingsQueries.radianceHistory(windowSeconds()),
    refetchInterval: 5_000,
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

export const useBenchmarkDetails = (id: () => number | undefined) =>
  useQuery(() => ({
    ...settingsQueries.benchmarkDetails(id() ?? 0),
    enabled: id() !== undefined,
  }));

const rereadBenchmarks = () => queryClient.invalidateQueries({ queryKey: settingsKeys.benchmarks });

export const useRunBenchmark = () =>
  useMutation(() => ({
    mutationFn: (body: BenchmarkRequestInput) =>
      api.request("POST /api/admin/benchmarks/run", { body }),
    onSettled: rereadBenchmarks,
  }));

export const useStopBenchmark = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/admin/benchmarks/run"),
    onSettled: rereadBenchmarks,
  }));

export const useDeleteBenchmark = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/admin/benchmarks/{id}", { params: { id: String(id) } }),
    onSettled: rereadBenchmarks,
  }));
