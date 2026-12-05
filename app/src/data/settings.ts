// Account settings: notifications, devices, sessions, preferences, MCP tokens and administration.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, queries } from "studio-web";
import type { StorePushPreferences } from "studio-web/types";

const keys = {
  admin: ["admin"],
  deployment: ["settings", "deployment"],
  preferences: ["settings", "preferences"],
  services: ["settings", "services"],
  sessions: ["settings", "sessions"],
  tokens: ["plugin", "mcp", "tokens"],
} as const;

export const useMe = () => useQuery(queries.me());

export const useDeployment = () =>
  useQuery({
    queryFn: ({ signal }) => api.request("GET /api/settings/deployment", { signal }),
    queryKey: keys.deployment,
  });

export function useNotificationKinds() {
  const client = useQueryClient();
  const current = useQuery(queries.notifications());
  const save = useMutation({
    mutationFn: (body: StorePushPreferences) =>
      api.request("PUT /api/settings/notifications", { body }),
    onSuccess: (saved) => client.setQueryData(queries.notifications().queryKey, saved),
  });
  return { current, save };
}

export function useDevices() {
  const client = useQueryClient();
  const devices = useQuery(queries.pushDevices());
  const remove = useMutation({
    mutationFn: (id: string) =>
      api.request("DELETE /api/push/subscriptions/{id}", { params: { id } }),
    onSettled: () => client.invalidateQueries({ queryKey: queries.pushDevices().queryKey }),
  });
  return { devices, remove };
}

export function useSessions() {
  const client = useQueryClient();
  const sessions = useQuery({
    queryFn: ({ signal }) => api.request("GET /api/sessions", { signal }),
    queryKey: keys.sessions,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.request("DELETE /api/sessions/{id}", { params: { id } }),
    onSettled: () => client.invalidateQueries({ queryKey: keys.sessions }),
  });
  return { revoke, sessions };
}

/** Free-form account preferences; Prompt History is the one with a plain on/off value. */
export function usePreferences() {
  const client = useQueryClient();
  const current = useQuery({
    queryFn: ({ signal }) => api.request("GET /api/preferences", { signal }),
    queryKey: keys.preferences,
  });
  const patch = useMutation({
    mutationFn: (body: Record<string, boolean>) => api.request("PATCH /api/preferences", { body }),
    onSuccess: (saved) => client.setQueryData(keys.preferences, saved),
  });
  return { current, patch };
}

export function useTokens(enabled: boolean) {
  const client = useQueryClient();
  const tokens = useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/plugins/mcp/tokens", { signal }),
    queryKey: keys.tokens,
  });
  const settle = () => client.invalidateQueries({ queryKey: keys.tokens });
  const create = useMutation({
    mutationFn: (label: string) => api.request("POST /api/plugins/mcp/tokens", { body: { label } }),
    onSettled: settle,
  });
  const revoke = useMutation({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/mcp/tokens/{id}", { params: { id } }),
    onSettled: settle,
  });
  return { create, revoke, tokens };
}

export const useServices = (enabled: boolean) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/services/status", { signal }),
    queryKey: keys.services,
  });

export const useAdmin = (enabled: boolean) => useQuery({ ...queries.admin(), enabled });

/** "5 Dec 2026" */
export const dateLabel = (time: number) =>
  new Date(time).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
