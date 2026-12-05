// Comparisons over the Compare plugin: the list, one comparison and what can be done to it.
// Compare's events (and its variants' job events) keep both current.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "studio-web";
import {
  type Comparison,
  compareKeys,
  compareQueries,
  type ComparisonFilter,
} from "studio-web/compare";

export type { Comparison, ComparisonFilter };
export type ComparisonRating = "dislike" | "like" | "neutral";

/** "3 Variants · Winner Picked" */
export const summaryOf = (comparison: Comparison) => {
  const count = comparison.variants?.length ?? 0;
  const variants = `${count} ${count === 1 ? "Variant" : "Variants"}`;
  return comparison.winnerId ? `${variants} · Winner Picked` : variants;
};

/** The variants' media in order; a variant still running has none yet. */
export const mediaOf = (comparison: Comparison) =>
  (comparison.variants ?? []).flatMap((variant) => variant.mediaIds ?? []);

export function useComparisons(filter: ComparisonFilter) {
  const list = useInfiniteQuery(compareQueries.list(filter));
  return { ...list, items: list.data?.pages.flatMap((page) => page.comparisons ?? []) ?? [] };
}

export const useComparison = (id: number) => useQuery(compareQueries.comparison(id));

export function useCompareActions() {
  const client = useQueryClient();
  const settle = () => client.invalidateQueries({ queryKey: compareKeys.all });
  const params = (id: number) => ({ id: String(id) });

  const edit = useMutation({
    mutationFn: ({ id, ...body }: { id: number; rating?: ComparisonRating; title?: string }) =>
      api.request("PATCH /api/plugins/compare/comparisons/{id}", { body, params: params(id) }),
    onSettled: settle,
  });
  const archive = useMutation({
    mutationFn: ({ archived, id }: { archived: boolean; id: number }) =>
      archived
        ? api.request("POST /api/plugins/compare/comparisons/{id}/restore", { params: params(id) })
        : api.request("DELETE /api/plugins/compare/comparisons/{id}", { params: params(id) }),
    onSettled: settle,
  });
  const again = useMutation({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/again", { params: params(id) }),
    onSettled: settle,
  });
  const winner = useMutation({
    mutationFn: ({ id, mediaId }: { id: number; mediaId: number | null }) =>
      api.request("PUT /api/plugins/compare/comparisons/{id}/winner", {
        body: { mediaId },
        params: params(id),
      }),
    onSettled: settle,
  });
  /** The comparison's prompt and variants as a run input, for the composer. */
  const template = (id: number) =>
    api.request("GET /api/plugins/compare/comparisons/{id}/recreate", { params: params(id) });

  return { again, archive, edit, template, winner };
}
