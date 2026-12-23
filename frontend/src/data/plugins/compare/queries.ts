import { api } from "../../../api/client.ts";
import type { CompareComparison } from "../../../api/types.gen.ts";
import { queryOptions } from "../../cache/options.ts";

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
