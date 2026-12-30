// Taste's profile, which its own pages, the composer, the Library and Dream's suggestions read.
import { api } from "../../api/client.ts";
import { queryOptions } from "../cache/options.ts";

export const tasteKeys = {
  all: ["plugin", "taste"],
  profile: ["plugin", "taste", "profile"],
} as const;

export const tasteQueries = {
  profile: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/taste/profile"),
      queryKey: tasteKeys.profile,
    }),
};
