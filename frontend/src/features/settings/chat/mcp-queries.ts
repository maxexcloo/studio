// The outside MCP servers a chat may call: adding, sharing and removing one, and choosing its tools.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { StudioRequest } from "../../../api/types.gen";
import { queryOptions } from "../../../data/cache/options";
import { mcpKeys } from "../../../data/plugin-cache/mcp";
import { queryClient } from "../../../queries/client/client";

/** Every tool an outside server offers, read from it each time, so a failure says it isn't answering. */
const serverToolsQuery = (id: string) =>
  queryOptions({
    queryFn: () => api.request("GET /api/plugins/mcp/servers/{id}/tools", { params: { id } }),
    queryKey: [...mcpKeys.servers, id, "tools"],
    retry: false,
    staleTime: 0,
  });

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
  useQuery(() => ({ ...serverToolsQuery(id()), select: (tools) => tools ?? [] }));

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
