import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
// Comparisons from the Compare plugin, which the viewer and the item menus open too; the data layer's
// sync refreshes the open one.
import type { CompareRunInputInput } from "../../api/types.gen";
import { queryOptions } from "../../data/cache/options";

export const compareKeys = {
  all: ["plugin", "compare"],
  comparison: (id: number) => ["plugin", "compare", "comparison", id],
} as const;

const compareQueries = {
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
/** Compares existing images as they are, generating nothing. */
export const useCompareMedia = () =>
  useMutation(() => ({
    mutationFn: (mediaIds: number[]) =>
      api.request("POST /api/plugins/compare/comparisons", { body: { mediaIds, prompt: "" } }),
  }));

export const useCompareRun = () =>
  useMutation(() => ({
    mutationFn: (run: CompareRunInputInput) =>
      api.request("POST /api/plugins/compare/comparisons", { body: run }),
  }));
