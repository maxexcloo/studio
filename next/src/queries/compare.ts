// Comparisons from the Compare plugin; studio-web's sync refreshes the list and the open one.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import { api } from "studio-web/client";
import {
  compareKeys,
  compareQueries,
  type Comparison,
  type ComparisonFilter,
} from "studio-web/compare";
import { dreamQueries } from "studio-web/dream/queries";
import type {
  CompareVariantInputInput,
  DreamCard,
  DreamFeedbackInput,
  StoreMedia,
  StudioRequest,
} from "studio-web/types";

import { queryClient } from "./client";
import { hasPlugin, useMe } from "./settings";

export const useComparison = (id: () => number) => useQuery(() => compareQueries.comparison(id()));
/** The comparison an item is part of, if it is one and the Compare plugin is on. */
export const useComparisonOf = (item: () => StoreMedia) => {
  const me = useMe();
  return useInfiniteQuery(() => {
    const options = compareQueries.list({ media: String(item().id) });
    const asks = item().compared && hasPlugin(me, "compare");
    return {
      ...options,
      queryFn: asks ? options.queryFn : () => ({ comparisons: [], nextCursor: "" }),
      select: (data) => data.pages[0]?.comparisons?.[0],
    };
  });
};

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
        body: { mediaId: mediaId ?? null },
      }),
    // The winner shows at once; the compare.changed event then refetches it.
    onMutate: ({ id, mediaId }) => {
      const key = compareKeys.comparison(id),
        before = queryClient.getQueryData<Comparison>(key);
      if (before) queryClient.setQueryData(key, { ...before, winnerId: mediaId });
      return before;
    },
    onError: (_e, { id }, before) =>
      before && queryClient.setQueryData(compareKeys.comparison(id), before),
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
    mediaIds: job.mediaIds,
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
