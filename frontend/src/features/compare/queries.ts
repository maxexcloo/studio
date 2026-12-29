// Comparisons from the Compare plugin; the data layer's sync refreshes the open one.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type { CompareComparison, CompareVariantInputInput } from "../../api/types.gen";
import { queryOptions } from "../../data/cache/options";

export type Comparison = CompareComparison;

export const compareKeys = {
  all: ["plugin", "compare"],
  comparison: (id: number) => ["plugin", "compare", "comparison", id],
} as const;

export const compareQueries = {
  comparison: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/compare/comparisons/{id}", {
          params: { id: String(id) },
        }),
      queryKey: compareKeys.comparison(id),
    }),
};

export const useComparison = (id: () => number) => useQuery(() => compareQueries.comparison(id()));
const param = (id: number) => ({ id: String(id) });
export const useCompareAgain = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/again", { params: param(id) }),
  }));
/** Compares existing images as they are, generating nothing. */
export const useCompareMedia = () =>
  useMutation(() => ({
    mutationFn: (mediaIds: number[]) =>
      api.request("POST /api/plugins/compare/comparisons", { body: { mediaIds, prompt: "" } }),
  }));
export const useRetryVariant = () =>
  useMutation(() => ({
    mutationFn: ({ id, position }: { id: number; position: number }) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/variants/{position}/retry", {
        params: { id: String(id), position: String(position) },
      }),
  }));
/** Makes the rest of the models chosen after a scout round, and drops what waits for the others. */
export const useContinueComparison = () =>
  useMutation(() => ({
    mutationFn: ({ id, models }: { id: number; models: string[] }) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/continue", {
        params: param(id),
        body: { models },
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
/** Archiving keeps a comparison's results in the gallery; Restore brings it back. */
export const useArchiveComparison = () =>
  useMutation(() => ({
    mutationFn: ({ id, restore }: { id: number; restore: boolean }) =>
      restore
        ? api.request("POST /api/plugins/compare/comparisons/{id}/restore", { params: param(id) })
        : api.request("DELETE /api/plugins/compare/comparisons/{id}", { params: param(id) }),
  }));
/**
 * Likes a side as the winner, taking the like from the rest, in place of an earlier pick; without
 * a side, clears the pick and takes its like.
 */
export const usePickWinner = () =>
  useMutation(() => ({
    mutationFn: ({ id, mediaId }: { id: number; mediaId?: number }) =>
      api.request("PUT /api/plugins/compare/comparisons/{id}/winner", {
        params: param(id),
        body: { mediaId: mediaId ?? null },
      }),
  }));
export const useAddVariants = () =>
  useMutation(() => ({
    mutationFn: ({ id, variants }: { id: number; variants: CompareVariantInputInput[] }) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/variants", {
        params: param(id),
        body: { variants },
      }),
  }));
export const comparisonTemplate = (id: number) =>
  api.request("GET /api/plugins/compare/comparisons/{id}/recreate", { params: param(id) });
