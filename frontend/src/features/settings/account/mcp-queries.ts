// The account's MCP tokens, which let outside apps use Studio.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import { queryOptions } from "../../../data/cache/options";
import { mcpKeys } from "../../../data/plugin-cache/mcp";
import { queryClient } from "../../../queries/client/client";

/** The account's MCP tokens by label, without their secrets. */
const mcpTokensQuery = () =>
  queryOptions({
    queryFn: () => api.request("GET /api/plugins/mcp/tokens"),
    queryKey: mcpKeys.tokens,
  });

export const useMcpTokens = () =>
  useQuery(() => ({ ...mcpTokensQuery(), select: (tokens) => tokens ?? [] }));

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
