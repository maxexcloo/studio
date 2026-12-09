import { useMutation, useQuery } from "@tanstack/solid-query";
import { cloudQueries } from "studio-web/cloud";
import { composerKeys, keys, queries, settingsKeys, settingsQueries } from "studio-web/core";
import type {
  DreamVersionedPolicyInput,
  StoreGroupInput,
  StoreQueueState,
  StoreWorkDefaultsInput,
} from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { dreamRoot } from "./dream";
import { useCloud } from "./models";
import { optimistic } from "./settings";

export const useAdmin = () => useQuery(() => queries.admin());
export const useDreamPolicy = () =>
  useQuery(() => ({
    queryKey: dreamPolicy,
    queryFn: () => api.request("GET /api/plugins/dream/policy"),
  }));
const dreamPolicy = [...dreamRoot, "policy"];
export const useAdminJobs = () =>
  useQuery(() => ({ ...settingsQueries.jobs(), select: (jobs) => jobs ?? [] }));
export const useFailed = () => useQuery(() => settingsQueries.failed());
/** Results by model and day over `days`, for one account's ID or everyone's (empty owner). */
export const useUsage = (days: () => number, owner: () => string = () => "") =>
  useQuery(() => ({
    queryKey: [...settingsKeys.usage, owner(), days()],
    queryFn: async () =>
      (await api.request("GET /api/usage-statistics", {
        query: { days: String(days()), owner: owner() || undefined },
      })) ?? [],
  }));
export const useInterfaceUsage = () => useQuery(() => settingsQueries.usageEvents());
export const useUpkeep = () => useQuery(() => settingsQueries.descriptions());
export const useTextCredits = () => useCloud(cloudQueries.credits, null);

type AccountPatch = {
  name?: string;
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
        | { op: "deleteGroup" | "defaultGroup"; group: string }
        | { op: "policy"; model: string; uncensored: boolean },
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
        case "policy":
          return api.request("PUT /api/admin/model-policy", {
            body: { model: change.model, uncensored: change.uncensored },
          });
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.admin }),
  }));
export const useSaveWorkDefaults = () =>
  useMutation(() => ({
    mutationFn: (body: StoreWorkDefaultsInput) => api.request("PUT /api/admin/work", { body }),
    onSuccess: (w) => queryClient.setQueryData(composerKeys.work, w),
  }));
export const useSaveDreamPolicy = () =>
  useMutation(() => ({
    mutationFn: (body: DreamVersionedPolicyInput) =>
      api.request("PUT /api/plugins/dream/policy", { body }),
    onSuccess: (p) => queryClient.setQueryData(dreamPolicy, p),
  }));
export const useAdminJobAction = () =>
  useMutation(() => ({
    mutationFn: (p: { action: "stop" | "retry" | "clear"; ids: number[] }) =>
      api.request("POST /api/admin/jobs", { body: p }),
    onSuccess: (jobs) => queryClient.setQueryData(settingsKeys.jobs, jobs),
  }));
export const useDeleteFailed = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/admin/failed", { query: {} }),
    onSuccess: (f) => {
      queryClient.setQueryData(settingsKeys.failed, f);
      void queryClient.invalidateQueries({ queryKey: settingsKeys.jobs });
    },
  }));
/** Holds every account's queue; the queue cache keeps its counts and takes the new hold. */
export const useHoldQueue = () =>
  useMutation(() => ({
    mutationFn: (paused: boolean) => api.request("PUT /api/admin/queue", { body: { paused } }),
    onMutate: (paused) => optimistic<StoreQueueState>(keys.queue, (q) => ({ ...q, held: paused })),
    onError: (_e, _p, context) => context?.rollBack(),
  }));
export const useInterfaceUsageChange = () =>
  useMutation(() => ({
    mutationFn: (enabled?: boolean): Promise<unknown> =>
      enabled === undefined
        ? api.request("DELETE /api/admin/usage-events")
        : api.request("PUT /api/admin/usage-events", { body: { enabled } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: settingsKeys.usageEvents }),
  }));
export const useRestart = () =>
  useMutation(() => ({ mutationFn: () => api.request("POST /api/admin/restart") }));
