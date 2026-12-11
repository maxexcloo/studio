import { useMutation, useQuery } from "@tanstack/solid-query";
import { api } from "studio-web/client";
import { keys, queries } from "studio-web/core";
import { mcpKeys, mcpQueries } from "studio-web/mcp";
import { disablePush, enablePush, pushStatus } from "studio-web/push";
import type { StorePushPreferences } from "studio-web/types";

import { queryClient, withRollback } from "./client";
import { optimistic } from "./settings";

const pushStatusKey = ["push-status"];

export const useNotifications = () => useQuery(() => queries.notifications());
export const useDevices = () =>
  useQuery(() => ({ ...queries.pushDevices(), select: (push) => push.devices ?? [] }));
export const useMcpTokens = () =>
  useQuery(() => ({ ...mcpQueries.tokens(), select: (tokens) => tokens ?? [] }));

export const useSaveNotifications = () =>
  useMutation(() =>
    withRollback({
      mutationFn: (patch: Partial<StorePushPreferences>) =>
        api.request("PUT /api/settings/notifications", { body: patch as StorePushPreferences }),
      onMutate: (patch) =>
        optimistic<StorePushPreferences>(keys.notifications, (p) => ({ ...p, ...patch })),
      onError: (_e, _p, context) => context?.rollBack(),
    }),
  );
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
      api.request("DELETE /api/push/subscriptions/{id}", { params: { id } }),
    onSettled: settle,
  }));
export const useNewToken = () =>
  useMutation(() => ({
    mutationFn: (label: string) => api.request("POST /api/plugins/mcp/tokens", { body: { label } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mcpKeys.tokens }),
  }));
export const useRevokeToken = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/mcp/tokens/{id}", { params: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mcpKeys.tokens }),
  }));
