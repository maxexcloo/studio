import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type {
  BenchmarkRequestInput,
  StoreGroupInput,
  StoreQueueState,
  StoreWorkDefaultsInput,
  HttpapiAccountWorkFormInput,
  TastePreferenceEditInput,
} from "../api/types.gen";
import { keys, queries, settingsKeys, settingsQueries } from "../data/core";
import { cloudQueries } from "../data/plugins/cloud/queries";
import { optimistic, queryClient } from "./client";
import { useCloud } from "./models";
import { patchCached } from "./settings";

export const useAdmin = () => useQuery(() => queries.admin());
export const useAdminJobs = () =>
  useQuery(() => ({ ...settingsQueries.jobs(), select: (jobs) => jobs ?? [] }));
export const useOwners = () =>
  useQuery(() => ({ ...settingsQueries.owners(), select: (owners) => owners ?? [] }));
export const useCards = () => useQuery(() => settingsQueries.cards());
/** Results by model and day over `days`, for one account's ID or everyone's (empty owner). */
export const useUsage = (days: () => number, owner: () => string = () => "") =>
  useQuery(() => ({
    ...settingsQueries.usage(owner() ? Number(owner()) : undefined, days()),
    select: (usage) => usage ?? [],
  }));
export const useUpkeep = () =>
  useQuery(() => ({ ...settingsQueries.descriptions(), refetchInterval: 60_000 }));
/** Catch Up: runs what Upkeep has left now, before Dream, and answers with the new status. */
export const useCatchUp = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/admin/gallery/descriptions"),
    onSuccess: (status) => queryClient.setQueryData(settingsKeys.descriptions, status),
  }));
/**
 * Normalise Metadata: previews, or applies, mapping the models, LoRAs, guides and templates stored
 * data names that no longer exist; applied, every cached item reads its names again.
 */
export const useNormalise = () =>
  useMutation(() => ({
    mutationFn: (apply: boolean) =>
      apply
        ? api.request("POST /api/library/normalise")
        : api.request("GET /api/library/normalise"),
    onSuccess: (result) => {
      if (result.applied && result.mapped?.length) void queryClient.invalidateQueries();
    },
  }));
/** A person's Defaults, Taste and Dream, which an administrator reads and sets from People. */
export function useAccountPreferences(
  id: () => number,
  plugins: { taste: boolean; dream: boolean },
) {
  const params = () => ({ id: String(id()) });
  const key = (name: string) => ["admin", "account", id(), name];
  const work = useQuery(() => ({
    queryKey: key("work"),
    queryFn: () => api.request("GET /api/admin/accounts/{id}/work", { params: params() }),
    // Private account records leave the cache once the dialog closes.
    gcTime: 0,
  }));
  const taste = useQuery(() => ({
    enabled: plugins.taste,
    queryKey: key("taste"),
    queryFn: () =>
      api.request("GET /api/plugins/taste/accounts/{id}/profile", { params: params() }),
    gcTime: 0,
  }));
  const dream = useQuery(() => ({
    enabled: plugins.dream,
    queryKey: key("dream"),
    queryFn: () => api.request("GET /api/plugins/dream/accounts/{id}/state", { params: params() }),
    gcTime: 0,
  }));
  const saveWork = useMutation(() => ({
    mutationFn: (body: HttpapiAccountWorkFormInput) =>
      api.request("PATCH /api/admin/accounts/{id}/work", { params: params(), body }),
    gcTime: 0,
    onSuccess: (saved) => queryClient.setQueryData(key("work"), saved),
  }));
  const saveTaste = useMutation(() => ({
    mutationFn: (body: TastePreferenceEditInput) =>
      api.request("PATCH /api/plugins/taste/accounts/{id}/profile", { params: params(), body }),
    gcTime: 0,
    onSuccess: (saved) => queryClient.setQueryData(key("taste"), saved),
  }));
  const setDream = useMutation(() => ({
    mutationFn: (on: boolean) =>
      api.request(
        on
          ? "POST /api/plugins/dream/accounts/{id}/resume"
          : "POST /api/plugins/dream/accounts/{id}/pause",
        { params: params() },
      ),
    gcTime: 0,
    onSuccess: (state) => queryClient.setQueryData(key("dream"), { paused: state.paused }),
  }));
  return { dream, saveTaste, saveWork, setDream, taste, work };
}
export const useTextCredits = () => useCloud(cloudQueries.credits, null);

type AccountPatch = {
  name?: string;
  subject?: string;
  role?: string;
  groupId?: string;
  disabled?: boolean;
  password?: string;
};
/** Every Users and Groups change; each refetches the admin state. */
export const useAdminChange = () =>
  useMutation(() => ({
    mutationFn: (
      change:
        | { op: "create"; account: AccountPatch }
        | { op: "update"; id: number; account: AccountPatch }
        | { op: "delete" | "gallery" | "taste"; id: number }
        | { op: "group"; group: StoreGroupInput; isNew: boolean }
        | { op: "deleteGroup" | "defaultGroup"; group: string },
    ): Promise<unknown> => {
      switch (change.op) {
        case "create":
          return api.request("POST /api/admin/accounts", { body: change.account });
        case "update":
          return api.request("PATCH /api/admin/accounts/{id}", {
            params: { id: String(change.id) },
            body: change.account,
          });
        case "delete":
          return api.request("DELETE /api/admin/accounts/{id}", {
            params: { id: String(change.id) },
          });
        case "gallery":
          return api.request("DELETE /api/admin/accounts/{id}/gallery", {
            params: { id: String(change.id) },
          });
        case "taste":
          return api.request("POST /api/plugins/taste/accounts/{id}/reset", {
            params: { id: String(change.id) },
          });
        case "group":
          return change.isNew
            ? api.request("POST /api/admin/groups", { body: change.group })
            : api.request("PUT /api/admin/groups/{group}", {
                params: { group: change.group.id },
                body: change.group,
              });
        case "deleteGroup":
          return api.request("DELETE /api/admin/groups/{group}", {
            params: { group: change.group },
          });
        case "defaultGroup":
          return api.request("PUT /api/admin/default-group", { body: { groupId: change.group } });
      }
    },
    // Passwords leave the mutation cache once the dialog closes.
    gcTime: 0,
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.admin }),
  }));
export const useSaveWorkDefaults = () =>
  useMutation(() => ({
    mutationFn: (body: StoreWorkDefaultsInput) => api.request("PUT /api/admin/work", { body }),
  }));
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
/** Pauses or resumes Studio's dispatch to a Radiance service, or stops the work running there. */
export const useServiceAction = () =>
  useMutation(() => ({
    mutationFn: (p: { service: string; action: "pause" | "resume" | "stop" }): Promise<unknown> => {
      const params = { service: p.service };
      switch (p.action) {
        case "pause":
          return api.request("POST /api/admin/services/{service}/pause", { params });
        case "resume":
          return api.request("POST /api/admin/services/{service}/resume", { params });
        case "stop":
          return api.request("POST /api/admin/services/{service}/stop", { params });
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
/** Asks one connection, or every one, whether it answers. */
export const testConnections = async (id?: string) =>
  (await api.request("GET /api/admin/connections/health", { query: { id } })).data ?? [];
export const useRestart = () =>
  useMutation(() => ({ mutationFn: () => api.request("POST /api/admin/restart") }));
export const useUpdateStatus = (enabled: () => boolean) =>
  useQuery(() => ({ ...settingsQueries.update(), enabled: enabled() }));
export const useCheckUpdate = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/admin/update/check"),
    onSuccess: (status) => queryClient.setQueryData(settingsKeys.update, status),
  }));
export const useApplyUpdate = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/admin/update"),
    onSuccess: (status) => queryClient.setQueryData(settingsKeys.update, status),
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
