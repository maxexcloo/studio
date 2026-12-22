import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { StorePushPreferences } from "../api/types.gen";
import { keys, queries } from "../data/core";
import { mcpKeys, mcpQueries } from "../data/plugins/mcp/queries";
import { disablePush, enablePush, pushStatus } from "../pwa/push";
import { optimistic, queryClient } from "./client";
import { patchCached } from "./settings";

const pushStatusKey = ["push-status"];

export const useNotifications = () => useQuery(() => queries.notifications());
export const useDevices = () =>
  useQuery(() => ({ ...queries.pushDevices(), select: (push) => push.devices ?? [] }));
export const useMcpTokens = () =>
  useQuery(() => ({ ...mcpQueries.tokens(), select: (tokens) => tokens ?? [] }));

export const useSaveNotifications = () => {
  const save = useMutation(() => ({
    mutationFn: (patch: Partial<StorePushPreferences>) =>
      api.request("PUT /api/plugins/push/preferences", { body: patch as StorePushPreferences }),
  }));
  return {
    mutate: optimistic(
      save,
      (patch) =>
        patchCached<StorePushPreferences>(keys.notifications, (p) => ({ ...p, ...patch })).rollBack,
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
