import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type {
  PushPreferences,
  PushPreferencesReply,
  StudioRequest,
  StudioResponse,
} from "../api/types.gen";
import { queryOptions } from "../data/cache/options";
import { keys, queries } from "../data/cache/queries";
import { settingsQueries } from "../data/cache/settings";
import { disablePush, enablePush, pushStatus } from "../pwa/push";
import { optimistic, queryClient } from "./client";
import { patchCached } from "./settings";

const pushStatusKey = ["push-status"];

export const useSessions = () =>
  useQuery(() => ({
    ...settingsQueries.sessions(),
    select: (list) => list ?? [],
  }));
export const useStats = () => useQuery(() => settingsQueries.stats());
/** Puts the account's own settings back to their defaults. */
export const useResetPreferences = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/preferences"),
    onSuccess: (prefs) => queryClient.setQueryData(keys.preferences, prefs),
  }));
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
      queryClient.setQueryData<StudioResponse<"GET /api/me">>(keys.me, (me) =>
        me ? { ...me, name: account.name } : me,
      );
    },
  }));
export const useSignOutSession = () =>
  useMutation(() => ({
    mutationFn: (id?: string): Promise<unknown> =>
      id
        ? api.request("DELETE /api/sessions/{id}", { params: { id } })
        : api.request("DELETE /api/sessions"),
  }));

export const useNotifications = () => useQuery(() => queries.notifications());
export const useDevices = () =>
  useQuery(() => ({ ...queries.pushDevices(), select: (push) => push.devices ?? [] }));
const mcpKeys = {
  servers: ["plugin", "mcp", "servers"],
  tokens: ["plugin", "mcp", "tokens"],
} as const;

const mcpQueries = {
  /** The account's outside servers by name, without their tokens. */
  servers: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/mcp/servers"),
      queryKey: mcpKeys.servers,
    }),
  /** Every tool an outside server offers, read from it each time, so a failure says it isn't answering. */
  serverTools: (id: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/mcp/servers/{id}/tools", { params: { id } }),
      queryKey: [...mcpKeys.servers, id, "tools"],
      retry: false,
      staleTime: 0,
    }),
  /** The account's MCP tokens by label, without their secrets. */
  tokens: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/mcp/tokens"),
      queryKey: mcpKeys.tokens,
    }),
};

export const useMcpTokens = () =>
  useQuery(() => ({ ...mcpQueries.tokens(), select: (tokens) => tokens ?? [] }));

/** The outside MCP servers Chat may call; none are read while the MCP plugin is off. */
export const useMcpServers = (enabled: () => boolean) =>
  useQuery(() => ({
    ...mcpQueries.servers(),
    enabled: enabled(),
    select: (servers) => servers ?? [],
  }));

export const useSaveNotifications = () => {
  const save = useMutation(() => ({
    // Studio saves every event's choice together, so a change goes with the rest as they stand.
    mutationFn: (patch: Partial<PushPreferences>) => {
      const { defaults: _, ...current } =
        queryClient.getQueryData<PushPreferencesReply>(keys.notifications) ?? {};
      return api.request("PUT /api/plugins/push/preferences", {
        body: { ...current, ...patch } as PushPreferences,
      });
    },
  }));
  return {
    mutate: optimistic(
      save,
      (patch) =>
        patchCached<PushPreferencesReply>(keys.notifications, (p) => ({ ...p, ...patch })).rollBack,
    ),
  };
};
export const usePushStatus = () =>
  useQuery(() => ({ queryKey: pushStatusKey, queryFn: pushStatus }));
const settle = () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: pushStatusKey }),
    queryClient.invalidateQueries({ queryKey: keys.pushDevices }),
  ]);
/** Subscribes this browser to Web Push; run from a tap. */
export const useEnablePush = () =>
  useMutation(() => ({ mutationFn: enablePush, onSettled: settle }));
export const useDisablePush = () =>
  useMutation(() => ({ mutationFn: disablePush, onSettled: settle }));
/** Removes another device. */
export const useRemoveDevice = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/push/subscriptions/{id}", { params: { id } }),
    onSettled: settle,
  }));
/** Adds a server, or changes the one `id` names, once it answers. */
export const useSaveServer = () =>
  useMutation(() => ({
    mutationFn: (v: { id?: string; body: StudioRequest<"POST /api/plugins/mcp/servers"> }) =>
      v.id
        ? api.request("PUT /api/plugins/mcp/servers/{id}", { params: { id: v.id }, body: v.body })
        : api.request("POST /api/plugins/mcp/servers", { body: v.body }),
    // The token leaves the mutation cache once the dialog closes.
    gcTime: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mcpKeys.servers }),
  }));
export const useServerTools = (id: () => string) =>
  useQuery(() => ({ ...mcpQueries.serverTools(id()), select: (tools) => tools ?? [] }));
/** Saves which of a server's tools are off; the rest are Chat's to call. */
export const useChooseServerTools = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; tools: Record<string, string> }) =>
      api.request("PUT /api/plugins/mcp/servers/{id}/tools", {
        params: { id: v.id },
        body: { tools: v.tools },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mcpKeys.servers, exact: true }),
  }));
/** Ticks a server for every new chat, or unticks it. */
export const useTickServer = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; on: boolean }) =>
      api.request("PUT /api/plugins/mcp/servers/{id}/default", {
        params: { id: v.id },
        body: { default: v.on },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mcpKeys.servers, exact: true }),
  }));
/** Offers an administrator's own server to everyone's chats, or stops offering it. */
export const useShareServer = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; on: boolean }) =>
      api.request("PUT /api/plugins/mcp/servers/{id}/shared", {
        params: { id: v.id },
        body: { shared: v.on },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mcpKeys.servers, exact: true }),
  }));
export const useRemoveServer = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/mcp/servers/{id}", { params: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mcpKeys.servers }),
  }));
export const useNewToken = () =>
  useMutation(() => ({
    mutationFn: (label: string) => api.request("POST /api/plugins/mcp/tokens", { body: { label } }),
    // The token leaves the mutation cache as soon as nothing shows it.
    gcTime: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mcpKeys.tokens }),
  }));
/** Gives a token a new secret; the old one stops working at once. */
export const useRotateToken = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("POST /api/plugins/mcp/tokens/{id}/rotate", { params: { id } }),
    gcTime: 0,
  }));
/** Shows a kept token again; it stays out of the query cache. */
export const useShowToken = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("GET /api/plugins/mcp/tokens/{id}/secret", { params: { id } }),
    gcTime: 0,
  }));
export const useRevokeToken = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/mcp/tokens/{id}", { params: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mcpKeys.tokens }),
  }));
