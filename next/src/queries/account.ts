import { useMutation, useQuery } from "@tanstack/solid-query";
import type { StorePushPreferences } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { keys } from "./keys";
import { optimistic } from "./settings";

const local = { devices: ["push-devices"], tokens: ["mcp-tokens"] };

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
