// Comparisons from the Compare plugin; `compare.changed` refreshes the list and the open one.
import { useMutation, useQuery } from "@tanstack/solid-query";
import type { StudioRequest } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { onEvent } from "./events";
import { keys } from "./keys";

export const useComparisons = () =>
  useQuery(() => ({
    queryKey: keys.comparisons,
    queryFn: async () =>
      (await api.request("GET /api/plugins/compare/comparisons")).comparisons ?? [],
  }));
export const useComparison = (id: () => number) =>
  useQuery(() => {
    const v = id();
    return {
      queryKey: keys.comparison(v),
      queryFn: () =>
        api.request("GET /api/plugins/compare/comparisons/{id}", { params: { id: String(v) } }),
    };
  });

onEvent("compare.changed", ({ id }) => {
  void queryClient.invalidateQueries({ queryKey: keys.comparisons });
  void queryClient.invalidateQueries({ queryKey: keys.comparison(id) });
});

const param = (id: number) => ({ id: String(id) });
export const useStartComparison = () =>
  useMutation(() => ({
    mutationFn: (input: StudioRequest<"POST /api/plugins/compare/comparisons">) =>
      api.request("POST /api/plugins/compare/comparisons", { body: input }),
  }));
export const useCompareAgain = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/again", { params: param(id) }),
  }));
export const useRetryVariant = () =>
  useMutation(() => ({
    mutationFn: ({ id, position }: { id: number; position: number }) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/variants/{position}/retry", {
        params: { id: String(id), position: String(position) },
      }),
  }));
export const usePickWinner = () =>
  useMutation(() => ({
    mutationFn: ({ id, mediaId }: { id: number; mediaId?: number }) =>
      api.request("PUT /api/plugins/compare/comparisons/{id}/winner", {
        params: param(id),
        body: { mediaId },
      }),
  }));
export const useRenameComparison = () =>
  useMutation(() => ({
    mutationFn: ({ id, title }: { id: number; title: string }) =>
      api.request("PATCH /api/plugins/compare/comparisons/{id}", {
        params: param(id),
        body: { title },
      }),
  }));
export const useDeleteComparison = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/compare/comparisons/{id}", { params: param(id) }),
  }));
