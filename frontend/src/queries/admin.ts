import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type {
  DreamVersionedPolicyInput,
  StoreGroupInput,
  StoreQueueState,
  StoreWorkDefaultsInput,
  StoreWorkOverridesInput,
  TastePreferenceEditInput,
} from "../api/types.gen";
import { keys, queries, settingsKeys, settingsQueries } from "../data/core";
import { cloudQueries } from "../data/plugins/cloud/queries";
import { dreamKeys, dreamQueries } from "../data/plugins/dream/queries";
import { optimistic, queryClient } from "./client";
import { useCloud } from "./models";
import { patchCached } from "./settings";

export const useAdmin = () => useQuery(() => queries.admin());
export const useDreamPolicy = () => useQuery(() => dreamQueries.policy());
export const useAdminJobs = () =>
  useQuery(() => ({ ...settingsQueries.jobs(), select: (jobs) => jobs ?? [] }));
export const useOwners = () =>
  useQuery(() => ({ ...settingsQueries.owners(), select: (owners) => owners ?? [] }));
export const useMaintenance = () => useQuery(() => settingsQueries.maintenance());
export const useFailed = () => useQuery(() => settingsQueries.failed());
/** Results by model and day over `days`, for one account's ID or everyone's (empty owner). */
export const useUsage = (days: () => number, owner: () => string = () => "") =>
  useQuery(() => ({
    ...settingsQueries.usage(owner() ? Number(owner()) : undefined, days()),
    select: (usage) => usage ?? [],
  }));
export const useUpkeep = () => useQuery(() => settingsQueries.descriptions());
/** Catch Up: retries what the background pass left undescribed and answers with the new status. */
export const useCatchUp = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/admin/gallery/descriptions"),
    onSuccess: (status) => queryClient.setQueryData(settingsKeys.descriptions, status),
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
    queryFn: ({ signal }) =>
      api.request("GET /api/admin/accounts/{id}/work", { params: params(), signal }),
  }));
  const taste = useQuery(() => ({
    enabled: plugins.taste,
    queryKey: key("taste"),
    queryFn: ({ signal }) =>
      api.request("GET /api/plugins/taste/accounts/{id}/profile", { params: params(), signal }),
  }));
  const dream = useQuery(() => ({
    enabled: plugins.dream,
    queryKey: key("dream"),
    queryFn: ({ signal }) =>
      api.request("GET /api/plugins/dream/accounts/{id}/state", { params: params(), signal }),
  }));
  const saveWork = useMutation(() => ({
    mutationFn: (body: StoreWorkOverridesInput) =>
      api.request("PATCH /api/admin/accounts/{id}/work", { params: params(), body }),
    onSuccess: (saved) => queryClient.setQueryData(key("work"), saved),
  }));
  const saveTaste = useMutation(() => ({
    mutationFn: (body: TastePreferenceEditInput) =>
      api.request("PATCH /api/plugins/taste/accounts/{id}/profile", { params: params(), body }),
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
    onSuccess: (state) => queryClient.setQueryData(key("dream"), { paused: state.paused }),
  }));
  return { dream, saveTaste, saveWork, setDream, taste, work };
}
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
  }));
export const useSaveDreamPolicy = () =>
  useMutation(() => ({
    mutationFn: (body: DreamVersionedPolicyInput) =>
      api.request("PUT /api/plugins/dream/policy", { body }),
    onSuccess: (p) => queryClient.setQueryData(dreamKeys.policy, p),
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
export const useHoldQueue = () => {
  const hold = useMutation(() => ({
    mutationFn: (paused: boolean) => api.request("PUT /api/admin/queue", { body: { paused } }),
  }));
  return {
    mutate: optimistic(
      hold,
      (paused) =>
        patchCached<StoreQueueState>(keys.queue, (q) => ({ ...q, held: paused })).rollBack,
    ),
  };
};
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
      api.request("POST /api/plugins/library/radiance/models/{name}/{action}", { params: p }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.services }),
  }));
export const useRestart = () =>
  useMutation(() => ({ mutationFn: () => api.request("POST /api/admin/restart") }));
