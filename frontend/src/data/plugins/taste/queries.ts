import { api } from "../../../api/client.ts";
import type { TasteProfile, TasteTrait } from "../../../api/types.gen.ts";
import { queryOptions } from "../../cache/options.ts";

export type { TasteProfile, TasteTrait };

export const tasteKeys = {
  all: ["plugin", "taste"],
  profile: ["plugin", "taste", "profile"],
} as const;

export const tasteQueries = {
  profile: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/taste/profile", { signal }),
      queryKey: tasteKeys.profile,
    }),
};
