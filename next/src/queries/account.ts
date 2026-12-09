import { useMutation, useQuery } from "@tanstack/solid-query";
import type { StorePushPreferences } from "studio-web/types";

import { api } from "../api/client";
import { disablePush, enablePush, pushStatus } from "../lib/push";
import { queryClient } from "./client";
import { onEvent } from "./events";
import { keys } from "./keys";
import { optimistic } from "./settings";

const local = { devices: ["push-devices"], status: ["push-status"], tokens: ["mcp-tokens"] };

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

export const useSaveNotifications = () =>
  useMutation(() => ({
    mutationFn: (patch: Partial<StorePushPreferences>) =>
      api.request("PUT /api/settings/notifications", { body: patch as StorePushPreferences }),
    onMutate: (patch) =>
      optimistic<StorePushPreferences>(keys.notifications, (p) => ({ ...p, ...patch })),
    onError: (_e, _p, context) => context?.rollBack(),
  }));
export const usePushStatus = () =>
  useQuery(() => ({ queryKey: local.status, queryFn: pushStatus }));
const settle = () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: local.status }),
    queryClient.invalidateQueries({ queryKey: local.devices }),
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
      api.request("DELETE /api/push/subscriptions/{id}", { params: { id } }),
    onSettled: settle,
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

onEvent("mcp.token.changed", () => void queryClient.invalidateQueries({ queryKey: local.tokens }));
