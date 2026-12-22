// Comparisons from the Compare plugin; the data layer's sync refreshes the list and the open one.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { CompareVariantInputInput } from "../api/types.gen";
import { compareQueries, type ComparisonFilter } from "../data/plugins/compare/queries";

export const useComparison = (id: () => number) => useQuery(() => compareQueries.comparison(id()));
/** How many comparisons of a kind there are, read only while `enabled`. */
export const useComparisonCount = (kind: () => string, enabled: () => boolean) =>
  useQuery(() => ({ ...compareQueries.count(kind()), enabled: enabled() }));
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

/** The saved comparisons, newest first, with the list's search, verdict filter and archive. */
export const useComparisonList = (filter: () => ComparisonFilter) =>
  useInfiniteQuery(() => compareQueries.list(filter()));
