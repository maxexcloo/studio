// Comparisons from the Compare plugin; the data layer's sync refreshes the list and the open one.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { CompareVariantInputInput, DreamCard, DreamFeedbackInput } from "../api/types.gen";
import {
  compareKeys,
  compareQueries,
  type Comparison,
  type ComparisonFilter,
} from "../data/plugins/compare/queries";
import { dreamQueries } from "../data/plugins/dream/queries";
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

/** Comparisons judged this session, kept out of sight until Dream's events drop them. */
const decided = new Set<number>();
/** Dream's comparisons waiting for a verdict, oldest first. */
export const useWaitingComparisons = (enabled: () => boolean) =>
  useQuery(() => {
    const options = dreamQueries.comparisons("image");
    return {
      ...options,
      enabled: enabled(),
      select: (data) =>
        (data.cards ?? []).filter((c) => c.status === "ready" && !decided.has(c.id)),
    };
  });

type Inputs = { sides?: { label?: string }[] };
/** A Dream comparison as Compare shows one: its question, its prompt and a side per run. */
export const dreamComparison = (card: DreamCard): Comparison => ({
  createdAt: card.createdAt,
  id: card.id,
  prompt: card.prompt,
  status: card.status,
  title: card.question || "Which Is Better?",
  variants: (card.jobs ?? []).map((job, position) => ({
    jobId: job.id,
    kind: card.kind,
    label: (card.inputs as Inputs | null)?.sides?.[position]?.label || job.label || "",
    media: job.media,
    model: job.model,
    position,
    progress: job.progress,
    provider: card.provider,
    status: job.status,
  })),
});

const refreshWaiting = () =>
  queryClient.invalidateQueries({ queryKey: dreamQueries.comparisons("image").queryKey });
/** Judges a Dream comparison; it leaves the waiting list at once. Undo returns it. */
export const useJudge = () => ({
  verdict: (id: number, body: DreamFeedbackInput) => {
    decided.add(id);
    return api
      .request("PUT /api/plugins/dream/cards/{id}/verdict", { params: param(id), body })
      .catch((e) => {
        decided.delete(id);
        throw e;
      })
      .finally(refreshWaiting);
  },
  undo: async (id: number) => {
    await api.request("DELETE /api/plugins/dream/cards/{id}/verdict", { params: param(id) });
    decided.delete(id);
    await refreshWaiting();
  },
});
