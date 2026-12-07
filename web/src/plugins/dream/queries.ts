import { queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client.ts";
import type { DreamCard, StudioResponse } from "../../api/types.gen.ts";

export type DreamState = StudioResponse<"GET /api/plugins/dream/state">;
export type DreamCards = StudioResponse<"GET /api/plugins/dream/cards">;
export type DreamKind = "image" | "video";
/** The card lists beyond the deck, newest first. */
export type DreamView = "discarded" | "review";
export type { DreamCard };

// Every key starts with ["plugin", "dream"], so one invalidation of `all` refreshes Dream.
export const dreamKeys = {
  all: ["plugin", "dream"],
  cards: ["plugin", "dream", "cards"],
  changes: (id: number) => ["plugin", "dream", "projects", id, "changes"] as const,
  comparisons: ["plugin", "dream", "comparisons"],
  count: ["plugin", "dream", "count"],
  history: ["plugin", "dream", "history"],
  inbox: ["plugin", "dream", "inbox"],
  keepRates: ["plugin", "dream", "keep-rates"],
  policy: ["plugin", "dream", "policy"],
  project: (id: number) => ["plugin", "dream", "projects", id] as const,
  projects: ["plugin", "dream", "projects"],
  results: (id: number) => ["plugin", "dream", "projects", id, "results"] as const,
  state: ["plugin", "dream", "state"],
  view: (view: DreamView) => ["plugin", "dream", "view", view] as const,
  week: ["plugin", "dream", "week"],
} as const;

/** A keep rate shows once this many verdicts back it. */
export const keepRateMinimum = 10;

export const dreamQueries = {
  cards: (kind: DreamKind) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/dream/cards", { query: { kind }, signal }),
      queryKey: [...dreamKeys.cards, kind],
    }),
  /** Active comparisons, which stay out of the Dream feed. */
  comparisons: (kind: DreamKind) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/dream/comparisons", { query: { kind }, signal }),
      queryKey: [...dreamKeys.comparisons, kind],
    }),
  /** Ready, pending and failed feed cards per kind, and ready comparisons; ready ones are the unseen. */
  count: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/dream/count", { signal }),
      queryKey: dreamKeys.count,
    }),
  /** How often recent verdicts kept each model's and LoRA's results. */
  keepRates: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/dream/keep-rates", { signal }),
      queryKey: dreamKeys.keepRates,
    }),
  /** The administrator's Dream policy for every account, with its version. */
  policy: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/dream/policy", { signal }),
      queryKey: dreamKeys.policy,
    }),
  state: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/dream/state", { signal }),
      queryKey: dreamKeys.state,
    }),
};
