// Comparisons from the Compare plugin; the data layer's sync refreshes the list and the open one.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { CompareVariantInputInput } from "../api/types.gen";
import {
  compareKeys,
  compareQueries,
  type Comparison,
  type ComparisonFilter,
} from "../data/plugins/compare/queries";
import { optimistic, queryClient } from "./client";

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
export const usePickWinner = () => {
  const pick = useMutation(() => ({
    mutationFn: ({ id, mediaId }: { id: number; mediaId?: number }) =>
      api.request("PUT /api/plugins/compare/comparisons/{id}/winner", {
        params: param(id),
        body: { mediaId: mediaId ?? null },
      }),
  }));
  // The winner shows at once; the compare.changed event then refetches it.
  return {
    mutate: optimistic(pick, ({ id, mediaId }) => {
      const key = compareKeys.comparison(id),
        before = queryClient.getQueryData<Comparison>(key);
      if (!before) return;
      queryClient.setQueryData(key, { ...before, winnerId: mediaId });
      return () => queryClient.setQueryData(key, before);
    }),
  };
};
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

/** The saved comparisons, newest first, with the list's search, verdict filter and archive. */
export const useComparisonList = (filter: () => ComparisonFilter) =>
  useInfiniteQuery(() => compareQueries.list(filter()));
