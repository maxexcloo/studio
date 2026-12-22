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
  count: (kind: string) => ["plugin", "compare", "count", kind],
  list: (filter: ComparisonFilter) => ["plugin", "compare", "list", filter],
  lists: ["plugin", "compare", "list"],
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
  /** How many comparisons of a kind the list opens on. */
  count: (kind: string) =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/compare/comparisons/count", { query: { kind } }),
      queryKey: compareKeys.count(kind),
      select: (data) => data.count,
    }),
  list: (filter: ComparisonFilter) =>
    infiniteQueryOptions({
      getNextPageParam: (page: ComparisonPage) => page.nextCursor || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        api.request("GET /api/plugins/compare/comparisons", {
          query: { ...filter, cursor: pageParam },
        }),
      queryKey: compareKeys.list(filter),
    }),
};
