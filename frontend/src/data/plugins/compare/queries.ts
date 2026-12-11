import { api } from "../../../api/client.ts";
import type { CompareComparison, StudioResponse, StudioRoutes } from "../../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../cache/options.ts";

export type Comparison = CompareComparison;
export type ComparisonPage = StudioResponse<"GET /api/plugins/compare/comparisons">;
export type ComparisonFilter = Omit<
  StudioRoutes["GET /api/plugins/compare/comparisons"]["query"],
  "cursor"
>;

export const compareKeys = {
  all: ["plugin", "compare"],
  comparison: (id: number) => ["plugin", "compare", "comparison", id],
  list: (filter: ComparisonFilter) => ["plugin", "compare", "list", filter],
  lists: ["plugin", "compare", "list"],
} as const;

export const compareQueries = {
  comparison: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/compare/comparisons/{id}", {
          params: { id: String(id) },
          signal,
        }),
      queryKey: compareKeys.comparison(id),
    }),
  list: (filter: ComparisonFilter) =>
    infiniteQueryOptions({
      getNextPageParam: (page: ComparisonPage) => page.nextCursor || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/compare/comparisons", {
          query: { ...filter, cursor: pageParam },
          signal,
        }),
      queryKey: compareKeys.list(filter),
    }),
};
