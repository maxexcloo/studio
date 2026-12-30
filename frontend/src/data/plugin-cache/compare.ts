// One comparison, which the viewer shows beside Compare's own screens.
import { api } from "../../api/client.ts";
import { queryOptions } from "../cache/options.ts";

export const compareKeys = {
  all: ["plugin", "compare"],
  comparison: (id: number) => ["plugin", "compare", "comparison", id],
  /** Every open comparison. */
  comparisons: ["plugin", "compare", "comparison"],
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
