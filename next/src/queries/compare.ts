// Comparisons from the Compare plugin; `compare.changed` refreshes the list and the open one.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import type {
  CompareComparison as Comparison,
  CompareVariantInputInput,
  DreamCard,
  DreamFeedbackInput,
  StudioRequest,
} from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { onEvent } from "./events";

const keys = {
  comparison: (id: number) => ["comparison", id],
  comparisons: ["comparisons"],
};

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
        body: { mediaId: mediaId ?? null },
      }),
    // The winner shows at once; the compare.changed event then refetches it.
    onMutate: ({ id, mediaId }) => {
      const key = keys.comparison(id),
        before = queryClient.getQueryData<Comparison>(key);
      if (before) queryClient.setQueryData(key, { ...before, winnerId: mediaId });
      return before;
    },
    onError: (_e, { id }, before) =>
      before && queryClient.setQueryData(keys.comparison(id), before),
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

export type ComparisonFilter = { q?: string; sort?: string; verdict?: string; archived?: boolean };
/** The saved comparisons, newest first, with the list's search, verdict filter and archive. */
export const useComparisonList = (filter: () => ComparisonFilter) =>
  useInfiniteQuery(() => {
    const f = filter();
    return {
      queryKey: [...keys.comparisons, "list", f],
      queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
        api.request("GET /api/plugins/compare/comparisons", {
          query: {
            cursor: pageParam,
            q: f.q || undefined,
            sort: f.sort,
            verdict: f.verdict,
            archived: f.archived ? "true" : undefined,
          },
        }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page: { nextCursor: string }) => page.nextCursor || undefined,
    };
  });

/** Comparisons judged this session, kept out of sight until Dream's events drop them. */
const decided = new Set<number>();
const waitingKey = [...keys.comparisons, "dream"];
/** Dream's comparisons waiting for a verdict, oldest first. */
export const useWaitingComparisons = (enabled: () => boolean) =>
  useQuery(() => ({
    enabled: enabled(),
    queryKey: waitingKey,
    queryFn: async () =>
      (
        (await api.request("GET /api/plugins/dream/comparisons", { query: { kind: "image" } }))
          .cards ?? []
      ).filter((c) => c.status === "ready"),
    select: (cards: DreamCard[]) => cards.filter((c) => !decided.has(c.id)),
  }));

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
    status: job.status,
  })),
});

const refreshWaiting = () => queryClient.invalidateQueries({ queryKey: waitingKey });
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
