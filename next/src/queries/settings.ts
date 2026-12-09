import { useMutation, useQuery } from "@tanstack/solid-query";
import type {
  DreamVersionedPolicyInput,
  HttpapiAppSetting,
  StoreGroupInput,
  StorePreferences,
  StorePreferencesInput,
  StorePushPreferences,
  StoreQueueState,
  StoreWorkDefaultsInput,
  StudioResponse,
} from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { onEvent } from "./events";
import { keys } from "./keys";

type Me = StudioResponse<"GET /api/me">;
const local = {
  interface: ["admin", "interface-usage"],
  devices: ["push-devices"],
  dreamPolicy: ["dream-policy"],
  failed: ["admin", "failed"],
  jobs: ["admin", "jobs"],
  signIn: ["sign-in"],
  tokens: ["mcp-tokens"],
  upkeep: ["admin", "upkeep"],
  usage: (days: number) => ["admin", "usage", days],
  credits: ["text-credits"],
  work: ["work-defaults"],
};

export const useMe = () =>
  useQuery(() => ({ queryKey: keys.me, queryFn: () => api.request("GET /api/me") }));
type MeQuery = ReturnType<typeof useMe>;
/** Whether the signed-in account administers Studio. */
export const isAdmin = (me: MeQuery) => me.data?.role === "administrator";
/** Whether Studio runs a plugin; an optional part hides while it doesn't. */
export const hasPlugin = (me: MeQuery, id: string) => !!me.data?.enabledPlugins?.includes(id);
export const usePreferences = () =>
  useQuery(() => ({
    queryKey: keys.preferences,
    queryFn: () => api.request("GET /api/preferences"),
  }));
export const useAppSettings = () =>
  useQuery(() => ({
    queryKey: keys.appSettings,
    queryFn: async () => (await api.request("GET /api/admin/settings")) ?? [],
  }));
export const useDeployment = () =>
  useQuery(() => ({
    queryKey: keys.deployment,
    queryFn: () => api.request("GET /api/settings/deployment"),
  }));
export const useSessions = () =>
  useQuery(() => ({
    queryKey: keys.sessions,
    queryFn: async () => (await api.request("GET /api/sessions")) ?? [],
  }));
export const useNotifications = () =>
  useQuery(() => ({
    queryKey: keys.notifications,
    queryFn: () => api.request("GET /api/settings/notifications"),
  }));
export const useDevices = () =>
  useQuery(() => ({
    queryKey: local.devices,
    queryFn: async () => (await api.request("GET /api/push/subscriptions")).devices ?? [],
  }));
export const useMcpTokens = () =>
  useQuery(() => ({
    queryKey: local.tokens,
    queryFn: async () => (await api.request("GET /api/plugins/mcp/tokens")) ?? [],
  }));
export const useAdmin = () =>
  useQuery(() => ({ queryKey: keys.admin, queryFn: () => api.request("GET /api/admin") }));
export const useWorkDefaults = () =>
  useQuery(() => ({ queryKey: local.work, queryFn: () => api.request("GET /api/settings/work") }));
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
export const useUsage = (days: () => number) =>
  useQuery(() => ({
    queryKey: local.usage(days()),
    queryFn: async () =>
      (await api.request("GET /api/usage-statistics", { query: { days: String(days()) } })) ?? [],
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
  return useQuery(() => ({
    enabled: hasPlugin(me, "cloud"),
    queryKey: local.credits,
    queryFn: () => api.request("GET /api/plugins/cloud/text-credits"),
  }));
};
export const useSignInInfo = () =>
  useQuery(() => ({
    queryKey: local.signIn,
    queryFn: () => api.request("GET /api/sign-in"),
    retry: false,
  }));

onEvent("preferences.changed", (p) => queryClient.setQueryData(keys.preferences, p));

/** Applies a patch to a cached value at once and puts it back if Studio refuses. */
function optimistic<T>(key: readonly unknown[], apply: (value: T) => T) {
  const previous = queryClient.getQueryData<T>(key);
  if (previous !== undefined) queryClient.setQueryData(key, apply(previous));
  return { rollBack: () => queryClient.setQueryData(key, previous) };
}

/** A switch that applies at once and rolls back if Studio refuses it. */
export const useSavePreferences = () =>
  useMutation(() => ({
    mutationFn: (patch: StorePreferencesInput) =>
      api.request("PATCH /api/preferences", { body: patch }),
    onMutate: (patch) =>
      optimistic<StorePreferences>(
        keys.preferences,
        (p) => ({ ...p, ...patch }) as StorePreferences,
      ),
    onError: (_e, _p, context) => context?.rollBack(),
  }));
export const useSaveSetting = () =>
  useMutation(() => ({
    mutationFn: ({ key, value }: { key: string; value: string | number | boolean }) =>
      api.request("PUT /api/admin/settings/{key}", { params: { key }, body: { value } }),
    onMutate: ({ key, value }) =>
      optimistic<HttpapiAppSetting[]>(keys.appSettings, (list) =>
        list.map((s) => (s.key === key ? { ...s, value, source: "app" } : s)),
      ),
    onError: (_e, _v, context) => context?.rollBack(),
    onSuccess: (list) => queryClient.setQueryData(keys.appSettings, list ?? []),
  }));
export const useSaveNotifications = () =>
  useMutation(() => ({
    mutationFn: (patch: Partial<StorePushPreferences>) =>
      api.request("PUT /api/settings/notifications", { body: patch as StorePushPreferences }),
    onMutate: (patch) =>
      optimistic<StorePushPreferences>(keys.notifications, (p) => ({ ...p, ...patch })),
    onError: (_e, _p, context) => context?.rollBack(),
  }));
/** Subscribes this browser to Web Push, or removes a device. */
export const usePushDevice = () =>
  useMutation(() => ({
    mutationFn: (p: { id: string; label?: string }): Promise<unknown> =>
      p.label
        ? api.request("POST /api/push/subscriptions", {
            body: {
              deviceId: p.id,
              label: p.label,
              subscription: {
                endpoint: "https://push.example.com/sample",
                keys: { auth: "", p256dh: "" },
              },
            },
          })
        : api.request("DELETE /api/push/subscriptions/{id}", { params: { id: p.id } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: local.devices }),
  }));
export const useSetUncensored = () =>
  useMutation(() => ({
    mutationFn: (on: boolean) =>
      api.request("PUT /api/me/features", { body: { uncensoredModels: on } }),
    onMutate: (on) =>
      optimistic<Me>(keys.me, (me) => ({
        ...me,
        access: { ...me.access, features: { ...me.access.features, uncensoredModels: on } },
      })),
    onError: (_e, _on, context) => context?.rollBack(),
  }));
// Forms that show their own error in place call these directly, outside the mutation cache's toast.
export const changePassword = (body: { current: string; password: string }) =>
  api.request("PUT /api/me/password", { body });
export const signIn = (p: { username: string; password: string; setUp: boolean }) =>
  api.request(p.setUp ? "POST /api/sign-in/set-up" : "POST /api/sign-in", {
    body: { username: p.username, password: p.password },
  });
export const useSignOutSession = () =>
  useMutation(() => ({
    mutationFn: (id?: string): Promise<unknown> =>
      id
        ? api.request("DELETE /api/sessions/{id}", { params: { id } })
        : api.request("DELETE /api/sessions"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.sessions }),
  }));
export const useNewToken = () =>
  useMutation(() => ({
    mutationFn: (label: string) => api.request("POST /api/plugins/mcp/tokens", { body: { label } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: local.tokens }),
  }));
export const useRevokeToken = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/mcp/tokens/{id}", { params: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: local.tokens }),
  }));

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
    onSuccess: (w) => queryClient.setQueryData(local.work, w),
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
