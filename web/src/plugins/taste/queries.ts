import { queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client.ts";
import type { TasteProfile } from "../../api/types.gen.ts";

export type { TasteProfile };
/** A learnt word, model, LoRA, shape or tag, with how strongly the ratings lean to it. */
export type TasteTrait = { kind: string; name: string; score: number };
/** What Studio learnt from the account's ratings (`GET /api/plugins/taste/explain`). */
export type TasteLearnt = {
  disliked?: TasteTrait[] | null;
  liked?: TasteTrait[] | null;
  samples?: number;
  summary?: string;
};

export const tasteKeys = {
  all: ["plugin", "taste"],
  explain: ["plugin", "taste", "explain"],
  profile: ["plugin", "taste", "profile"],
} as const;

export const tasteQueries = {
  explain: () =>
    queryOptions({
      queryFn: async ({ signal }) =>
        (await api.request("GET /api/plugins/taste/explain", { signal })) as TasteLearnt | null,
      queryKey: tasteKeys.explain,
    }),
  profile: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/taste/profile", { signal }),
      queryKey: tasteKeys.profile,
    }),
};
