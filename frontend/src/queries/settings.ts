import { useMutation, useQuery } from "@tanstack/solid-query";

import { api, StudioError } from "../api/client";
import type {
  HttpapiAppSetting,
  StorePreferences,
  StorePreferencesInput,
  StudioRequest,
  StudioResponse,
} from "../api/types.gen";
import {
  composerQueries,
  keys,
  queries,
  queryOptions,
  settingsKeys,
  settingsQueries,
} from "../data/core";
import { adopt } from "../lib/account";
import { disablePush } from "../pwa/push";
import { optimistic, queryClient } from "./client";

type Me = StudioResponse<"GET /api/me">;

const SIGN_IN = "sign-in";
/** Where this tab was before single sign-on, which returns to the app's root. */
export const DESTINATION = "studio-sign-in-destination";
/** A path in this app, so a link cannot send anyone elsewhere. */
export const appPath = (p: string | undefined) =>
  p !== undefined && p.startsWith("/") && !p.startsWith("//") && !p.includes("\\") ? p : undefined;
const returnToDestination = () => {
  const to = appPath(sessionStorage.getItem(DESTINATION) ?? undefined);
  sessionStorage.removeItem(DESTINATION);
  if (to) location.replace(to);
};
export const isSignedOut = (e: unknown) => e instanceof StudioError && e.status === 401;
/** An account without a session goes to sign-in, which brings it back to the page it left. */
export const toSignIn = () => {
  const here = location.pathname + location.search;
  if (here.startsWith(`/${SIGN_IN}`)) return;
  // Single sign-on ending at the root says how it went, which Sign In shows rather than starting over.
  const outcome = new URLSearchParams(location.search).get(SIGN_IN);
  location.replace(
    `/${SIGN_IN}?${outcome ? `${SIGN_IN}=${outcome}` : `next=${encodeURIComponent(here)}`}`,
  );
};
/** The signed-in account; reading it adopts the account's saved state or sends a signed-out tab to sign-in. */
export const meQuery = queryOptions({
  queryKey: keys.me,
  queryFn: () =>
    api.request("GET /api/me").then(
      (me) => {
        adopt(me.id);
        returnToDestination();
        return me;
      },
      (e: unknown) => {
        if (isSignedOut(e)) toSignIn();
        throw e;
      },
    ),
});
export const useMe = () => useQuery(() => meQuery);
type MeQuery = ReturnType<typeof useMe>;
/** Whether the signed-in account administers Studio. */
export const isAdmin = (me: MeQuery) => me.data?.role === "administrator";
/** Whether Studio runs a plugin and the account's group allows it; an optional part hides while it doesn't. */
export const hasPlugin = (me: { data?: MeQuery["data"] }, id: string) =>
  !!me.data?.enabledPlugins?.includes(id) && me.data.access.features?.[id] !== false;
export const usePreferences = () => useQuery(() => queries.preferences());
export const useAppSettings = () =>
  useQuery(() => ({
    ...settingsQueries.configuration(),
    select: (list) => list ?? [],
  }));
export const useDeployment = () => useQuery(() => queries.deployment());
/** Settings › Defaults as an administrator saved it, for everyone. */
export const useStudioDefaults = () => useQuery(() => composerQueries.work());
const OVERRIDES = [
  "editModel",
  "imageCount",
  "imageModel",
  "textModel",
  "videoModel",
  "videoSeconds",
] as const;
/** The defaults new work starts with: the account's own choices over Studio's. */
export function useWorkDefaults() {
  const preferences = usePreferences();
  return useQuery(() => ({
    ...composerQueries.work(),
    select: (work) => {
      const merged = { ...work };
      for (const key of OVERRIDES) {
        const own = preferences.data?.[key];
        if (own) Object.assign(merged, { [key]: own });
      }
      return merged;
    },
  }));
}
export const useSessions = () =>
  useQuery(() => ({
    ...settingsQueries.sessions(),
    select: (list) => list ?? [],
  }));
export const useStats = () => useQuery(() => settingsQueries.stats());
export const useSignInInfo = () => useQuery(() => ({ ...queries.signIn(), retry: false }));

/** Applies a patch to a cached value at once and puts it back if Studio refuses. */
export function patchCached<T>(key: readonly unknown[], apply: (value: T) => T) {
  const previous = queryClient.getQueryData<T>(key);
  const applied = previous === undefined ? undefined : apply(previous);
  if (applied !== undefined) queryClient.setQueryData(key, applied);
  return {
    // Puts back only what this edit changed, so an event that arrived meanwhile survives.
    rollBack: () =>
      queryClient.setQueryData(key, (current: T | undefined) => {
        if (current === applied || typeof current !== "object" || current === null) return previous;
        const merged = (Array.isArray(current) ? [...current] : { ...current }) as Record<
          string,
          unknown
        >;
        for (const k of Object.keys(previous as object)) {
          const was = (previous as Record<string, unknown>)[k];
          const did = (applied as Record<string, unknown>)[k];
          if (did !== was && merged[k] === did) merged[k] = was;
        }
        return merged as T;
      }),
  };
}

/** A switch that applies at once and rolls back if Studio refuses it. */
export const useSavePreferences = () => {
  const save = useMutation(() => ({
    mutationFn: (patch: StorePreferencesInput) =>
      api.request("PATCH /api/preferences", { body: patch }),
  }));
  return {
    mutate: optimistic(
      save,
      (patch) =>
        patchCached<StorePreferences>(
          keys.preferences,
          (p) =>
            ({
              ...p,
              ...patch,
              ...(patch.appearance && {
                appearance: { ...p.appearance, ...patch.appearance },
              }),
              ...(patch.chatRead && { chatRead: { ...p.chatRead, ...patch.chatRead } }),
            }) as StorePreferences,
        ).rollBack,
    ),
  };
};
/** Puts the account's own settings back to their defaults. */
export const useResetPreferences = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/preferences"),
    onSuccess: (prefs) => queryClient.setQueryData(keys.preferences, prefs),
  }));
export const useSaveSetting = () => {
  const save = useMutation(() => ({
    mutationFn: ({ key, value }: { key: string; value: HttpapiAppSetting["value"] }) =>
      api.request("PUT /api/admin/settings/{key}", {
        params: { key },
        body: { value },
      }),
    onSuccess: (list) => queryClient.setQueryData(settingsKeys.configuration, list ?? []),
  }));
  return {
    get isPending() {
      return save.isPending;
    },
    mutate: optimistic(
      save,
      ({ key, value }) =>
        patchCached<HttpapiAppSetting[] | null>(
          settingsKeys.configuration,
          (list) =>
            list?.map((s) => (s.key === key ? { ...s, value, source: "app", restart: true } : s)) ??
            null,
        ).rollBack,
    ),
  };
};
/** Saves where Radiance runs, restarting Studio when the address needs it; a failure shows in the form. */
export const useConnectRadiance = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: async (value: string) => {
      const list = await api.request("PUT /api/admin/settings/{key}", {
        params: { key: "radiance.url" },
        body: { value },
      });
      queryClient.setQueryData(settingsKeys.configuration, list ?? []);
      if (list?.find((s) => s.key === "radiance.url")?.restart)
        await api.request("POST /api/admin/restart", {});
    },
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: queries.deployment().queryKey,
      }),
  }));
export const useSetUncensored = () => {
  const set = useMutation(() => ({
    mutationFn: (on: boolean) =>
      api.request("PUT /api/me/features", { body: { uncensoredModels: on } }),
  }));
  return {
    mutate: optimistic(
      set,
      (on) =>
        patchCached<Me>(keys.me, (me) => ({
          ...me,
          access: {
            ...me.access,
            features: { ...me.access.features, uncensoredModels: on },
          },
        })).rollBack,
    ),
  };
};
// Forms that show their own error in place call these directly, outside the mutation cache's toast.
export const changePassword = (body: { current: string; password: string }) =>
  api.request("PUT /api/me/password", { body });
export const changeUsername = (body: { current: string; username: string }) =>
  api.request("PUT /api/me/username", { body });
/** Ends this session, then shows sign-in; the shell's Sign Out calls it. */
export const signOut = async () => {
  await disablePush().catch(() => {});
  await api.request("POST /api/auth/logout");
  location.assign(`/${SIGN_IN}?sign-in=signed-out`);
};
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
  }));
export const useSubmitProblems = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: (body: StudioRequest<"POST /api/problems">) =>
      api.request("POST /api/problems", { body }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: settingsKeys.problems }),
  }));
