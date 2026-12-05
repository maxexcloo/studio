import { queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client.ts";
import type { DreamCard, StudioResponse } from "../../api/types.gen.ts";

export type DreamState = StudioResponse<"GET /api/plugins/dream/state">;
export type DreamCards = StudioResponse<"GET /api/plugins/dream/cards">;
export type { DreamCard };

export const dreamKeys = {
  cards: ["plugin", "dream", "cards"],
  state: ["plugin", "dream", "state"],
} as const;

export const dreamQueries = {
  cards: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/dream/cards", { signal }),
      queryKey: dreamKeys.cards,
    }),
  state: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/dream/state", { signal }),
      queryKey: dreamKeys.state,
    }),
};
