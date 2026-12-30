// Storyboard's cache keys and reads, apart from the hooks in queries.ts, as its event handlers need only these.
import { api } from "../../api/client.ts";
import { queryOptions } from "../../data/cache/options.ts";

export const storyboardKeys = {
  all: ["plugin", "storyboard"],
  list: ["plugin", "storyboard", "list"],
  storyboard: (id: number) => ["plugin", "storyboard", "storyboard", id],
  /** Every open storyboard. */
  storyboards: ["plugin", "storyboard", "storyboard"],
} as const;

export const storyboardQueries = {
  list: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/storyboard/storyboards"),
      queryKey: storyboardKeys.list,
    }),
  storyboard: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/storyboard/storyboards/{id}", {
          params: { id: String(id) },
        }),
      queryKey: storyboardKeys.storyboard(id),
    }),
};
