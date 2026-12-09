import { useMutation, useQuery } from "@tanstack/solid-query";
import type {
  HttpapiAppSetting,
  StorePreferences,
  StorePreferencesInput,
  StudioResponse,
} from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { onEvent } from "./events";
import { keys } from "./keys";

type Me = StudioResponse<"GET /api/me">;
const local = { signIn: ["sign-in"], work: ["work-defaults"] };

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
export const useWorkDefaults = () =>
  useQuery(() => ({ queryKey: local.work, queryFn: () => api.request("GET /api/settings/work") }));
export const useSessions = () =>
  useQuery(() => ({
    queryKey: keys.sessions,
    queryFn: async () => (await api.request("GET /api/sessions")) ?? [],
  }));
export const useSignInInfo = () =>
  useQuery(() => ({
    queryKey: local.signIn,
    queryFn: () => api.request("GET /api/sign-in"),
    retry: false,
  }));

onEvent("preferences.changed", (p) => queryClient.setQueryData(keys.preferences, p));

/** Applies a patch to a cached value at once and puts it back if Studio refuses. */
export function optimistic<T>(key: readonly unknown[], apply: (value: T) => T) {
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
    mutationFn: ({ key, value }: { key: string; value: HttpapiAppSetting["value"] }) =>
      api.request("PUT /api/admin/settings/{key}", { params: { key }, body: { value } }),
    onMutate: ({ key, value }) =>
      optimistic<HttpapiAppSetting[]>(keys.appSettings, (list) =>
        list.map((s) => (s.key === key ? { ...s, value, source: "app", restart: true } : s)),
      ),
    onError: (_e, _v, context) => context?.rollBack(),
    onSuccess: (list) => queryClient.setQueryData(keys.appSettings, list ?? []),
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
