import { useMutation, useQuery } from "@tanstack/solid-query";
import type {
  DreamVersionedPolicyInput,
  StoreGroupInput,
  StoreQueueState,
  StoreWorkDefaultsInput,
} from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { keys } from "./keys";
import { hasPlugin, optimistic, useMe } from "./settings";

const local = {
  credits: ["text-credits"],
  dreamPolicy: ["dream-policy"],
  failed: ["admin", "failed"],
  interface: ["admin", "interface-usage"],
  jobs: ["admin", "jobs"],
  upkeep: ["admin", "upkeep"],
  usage: (days: number, owner: string) => ["admin", "usage", days, owner],
};

export const useAdmin = () =>
  useQuery(() => ({ queryKey: keys.admin, queryFn: () => api.request("GET /api/admin") }));
export const useDreamPolicy = () =>
  useQuery(() => ({
    queryKey: local.dreamPolicy,
    queryFn: () => api.request("GET /api/plugins/dream/policy"),
  }));
export const useAdminJobs = () =>
  useQuery(() => ({
    queryKey: local.jobs,
    queryFn: async () => (await api.request("GET /api/admin/jobs")) ?? [],
  }));
export const useFailed = () =>
  useQuery(() => ({ queryKey: local.failed, queryFn: () => api.request("GET /api/admin/failed") }));
/** Results by model and day over `days`, for one account's ID or everyone's (empty owner). */
export const useUsage = (days: () => number, owner: () => string = () => "") =>
  useQuery(() => ({
    queryKey: local.usage(days(), owner()),
    queryFn: async () =>
      (await api.request("GET /api/usage-statistics", {
        query: { days: String(days()), owner: owner() || undefined },
      })) ?? [],
  }));
export const useInterfaceUsage = () =>
  useQuery(() => ({
    queryKey: local.interface,
    queryFn: () => api.request("GET /api/admin/usage-events"),
  }));
export const useUpkeep = () =>
  useQuery(() => ({
    queryKey: local.upkeep,
    queryFn: () => api.request("GET /api/admin/gallery/descriptions"),
  }));
export const useTextCredits = () => {
  const me = useMe();
  // Stays enabled, answering empty without the plugin, so a reader inside <Loading> never waits on it.
  return useQuery(() => ({
    queryKey: local.credits,
    queryFn: () =>
      hasPlugin(me, "cloud") ? api.request("GET /api/plugins/cloud/text-credits") : null,
  }));
};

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
    onSuccess: (w) => queryClient.setQueryData(["work-defaults"], w),
  }));
export const useSaveDreamPolicy = () =>
  useMutation(() => ({
    mutationFn: (body: DreamVersionedPolicyInput) =>
      api.request("PUT /api/plugins/dream/policy", { body }),
    onSuccess: (p) => queryClient.setQueryData(local.dreamPolicy, p),
  }));
export const useAdminJobAction = () =>
  useMutation(() => ({
    mutationFn: (p: { action: "stop" | "retry" | "clear"; ids: number[] }) =>
      api.request("POST /api/admin/jobs", { body: p }),
    onSuccess: (jobs) => queryClient.setQueryData(local.jobs, jobs ?? []),
  }));
export const useDeleteFailed = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/admin/failed", { query: {} }),
    onSuccess: (f) => {
      queryClient.setQueryData(local.failed, f);
      void queryClient.invalidateQueries({ queryKey: local.jobs });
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
    onSettled: () => queryClient.invalidateQueries({ queryKey: local.interface }),
  }));
export const useRestart = () =>
  useMutation(() => ({ mutationFn: () => api.request("POST /api/admin/restart") }));
