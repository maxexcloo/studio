import { useMutation, useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";

import { api, ProxySignedOut, StudioError } from "../api/client";
import type {
  PluginAppSetting,
  StorePreferences,
  StorePreferencesInput,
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
import { appPath } from "../lib/link";
import { unsubscribePush } from "../pwa/push";
import { noop, optimistic, queryClient, reportError, shared } from "./client";

type Me = StudioResponse<"GET /api/me">;

const SIGN_IN = "sign-in";
/** Where this tab was before single sign-on, which returns to the app's root. */
export const DESTINATION = "studio-sign-in-destination";
const returnToDestination = () => {
  const to = appPath(sessionStorage.getItem(DESTINATION) ?? undefined);
  sessionStorage.removeItem(DESTINATION);
  if (to) location.replace(to);
};
export const isSignedOut = (e: unknown) => e instanceof StudioError && e.status === 401;
const PROXY_SIGN_IN = "studio-proxy-sign-in";
/**
 * An account without a session goes to sign-in, which brings it back to the page it left and, where
 * the session ended while Studio was open, waits for a press before any single sign-on. A proxy's
 * own sign-in shows on any page Studio's service worker leaves to the network, at most once in 10 s so
 * a proxy that keeps asking never loops.
 */
export const toSignIn = (proxy = false) => {
  const here = location.pathname + location.search;
  if (proxy) {
    if (Date.now() - Number(sessionStorage.getItem(PROXY_SIGN_IN)) < 10_000) return;
    sessionStorage.setItem(PROXY_SIGN_IN, String(Date.now()));
    location.replace(api.url("GET /api/auth/return", { query: { to: here } }));
    return;
  }
  if (here.startsWith(`/${SIGN_IN}`)) return;
  // Single sign-on ending at the root says how it went, which Sign In shows rather than starting over.
  const outcome = new URLSearchParams(location.search).get(SIGN_IN);
  const ended = queryClient.getQueryData(keys.me) ? `${SIGN_IN}=ended&` : "";
  location.replace(
    `/${SIGN_IN}?${outcome ? `${SIGN_IN}=${outcome}` : `${ended}next=${encodeURIComponent(here)}`}`,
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
        if (isSignedOut(e)) toSignIn(e instanceof ProxySignedOut);
        throw e;
      },
    ),
});
export const useMe = shared(() =>
  useQuery(
    () => meQuery,
    () => queryClient,
  ),
);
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
/** Settings › Models as an administrator saved it, for everyone. */
export const useStudioDefaults = () => useQuery(() => composerQueries.work());
const OVERRIDES = ["imageCount", "imageModel", "textModel", "videoModel", "videoSeconds"] as const;
/** The defaults new work starts with: the account's own choices over Studio's. */
export function useWorkDefaults() {
  const preferences = usePreferences(),
    work = useStudioDefaults();
  // Merged here, as a query's `select` that reads another query has Solid build its component twice.
  const data = createMemo(() => {
    const merged = { ...work.data };
    for (const key of OVERRIDES) {
      const own = preferences.data?.[key];
      if (own) Object.assign(merged, { [key]: own });
    }
    return merged;
  });
  return {
    get data() {
      return data();
    },
    get isSuccess() {
      return work.isSuccess && preferences.isSuccess;
    },
  };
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
        if (
          current === applied ||
          typeof current !== "object" ||
          current === null ||
          typeof previous !== "object" ||
          previous === null ||
          typeof applied !== "object" ||
          applied === null
        )
          return previous;
        const prev = previous as Record<string, unknown>;
        const next = applied as Record<string, unknown>;
        const merged = (Array.isArray(current) ? [...current] : { ...current }) as Record<
          string,
          unknown
        >;
        for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
          const had = Object.hasOwn(prev, k);
          const was = prev[k];
          const did = next[k];
          if (did !== was && merged[k] === did) {
            if (had) merged[k] = was;
            else delete merged[k];
          }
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
              // As it is sent: a field left undefined changes nothing.
              ...(JSON.parse(JSON.stringify(patch)) as StorePreferencesInput),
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
    mutationFn: ({ key, value }: { key: string; value: PluginAppSetting["value"] }) =>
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
        patchCached<PluginAppSetting[] | null>(
          settingsKeys.configuration,
          (list) =>
            list?.map((s) =>
              s.key === key ? { ...s, value, source: s.writable ? "file" : "app" } : s,
            ) ?? null,
        ).rollBack,
    ),
  };
};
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
            off: on ? [] : ["uncensoredModels"],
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
/** Updates the signed-in account's display name without altering its sign-in identity. */
export const useRenameMe = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: (name: string) => api.request("PATCH /api/me", { body: { name } }),
    onSuccess: (account) => {
      queryClient.setQueryData<Me>(keys.me, (me) => (me ? { ...me, name: account.name } : me));
    },
  }));
/**
 * Ends this session, and this browser's notifications with it, then shows sign-in; the shell's Sign
 * Out calls it. One that fails says so and changes nothing.
 */
export const signOut = async () => {
  try {
    await api.request("POST /api/auth/logout");
  } catch (e) {
    return reportError(e);
  }
  await unsubscribePush().catch(noop);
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
