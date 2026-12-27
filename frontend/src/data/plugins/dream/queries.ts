import { api } from "../../../api/client.ts";
import type { DreamCard, StudioResponse } from "../../../api/types.gen.ts";
import { queryOptions } from "../../cache/options.ts";

export type DreamState = StudioResponse<"GET /api/plugins/dream/state">;
export type DreamCards = StudioResponse<"GET /api/plugins/dream/cards">;
export type DreamKind = "image" | "video";
/** What the deck shows: a kind or both (`""`), its filters (`""` for any) and its order. */
export type DeckView = {
  kind: DreamKind | "";
  status: "" | "discarded";
  aspect: string;
  family: string;
  format: string;
  length: string;
  lora: string;
  source: string;
  model: string;
  project: string;
  sort: "mixed" | "newest" | "oldest";
  seed: string;
};
export type { DreamCard };

// Every key starts with ["plugin", "dream"], so one invalidation of `all` refreshes Dream.
export const dreamKeys = {
  all: ["plugin", "dream"],
  cards: ["plugin", "dream", "cards"],
  chats: ["plugin", "dream", "chats"],
  changes: (id: number) => ["plugin", "dream", "projects", id, "changes"] as const,
  count: ["plugin", "dream", "count"],
  estimate: (hours = "") => ["plugin", "dream", "estimate", hours] as const,
  inbox: ["plugin", "dream", "inbox"],
  likeRates: ["plugin", "dream", "like-rates"],
  morning: ["plugin", "dream", "morning"],
  past: ["plugin", "dream", "past"],
  quality: ["plugin", "dream", "quality"],
  project: (id: number) => ["plugin", "dream", "projects", id] as const,
  projects: ["plugin", "dream", "projects"],
  results: (id: number) => ["plugin", "dream", "projects", id, "results"] as const,
  sources: (id: number) => ["plugin", "dream", "projects", id, "sources"] as const,
  state: ["plugin", "dream", "state"],
} as const;

/** When each card's latest event arrived, which a count fetched after it includes. */
export const cardSeen = new Map<number, number>();
/** Cards an event reported no longer ready, which a mixed deck drops though no refetch lists them. */
export const cardGone = new Set<number>();

/** A like rate shows once this many verdicts back it. */
export const likeRateMinimum = 10;

export const dreamQueries = {
  cards: ({
    kind,
    status,
    aspect,
    family,
    format,
    length,
    lora,
    source,
    model,
    project,
    sort,
    seed,
  }: DeckView) =>
    queryOptions({
      // A mixed deck keeps one seeded order until Mixed is chosen again.
      queryFn: () =>
        api.request("GET /api/plugins/dream/cards", {
          query: {
            kind,
            status: status || undefined,
            aspect,
            family,
            format,
            length,
            lora,
            source,
            model,
            project,
            sort,
            seed: sort === "mixed" ? seed : undefined,
          },
        }),
      queryKey: [
        ...dreamKeys.cards,
        kind,
        status,
        aspect,
        family,
        format,
        length,
        lora,
        source,
        model,
        project,
        sort,
        sort === "mixed" ? seed : "",
      ],
    }),
  /**
   * Ready, pending and failed feed cards per kind, and ready comparisons; ready ones are the unseen.
   * `asOf` is when the fetch began, so a change Studio saved before then is counted.
   */
  count: () =>
    queryOptions({
      queryFn: async () => {
        const asOf = performance.now();
        return { ...(await api.request("GET /api/plugins/dream/count")), asOf };
      },
      queryKey: dreamKeys.count,
    }),
  /** About how many items a day Dream makes in the given hours, or in its own. */
  estimate: (hours?: string) =>
    queryOptions({
      placeholderData: (before: StudioResponse<"GET /api/plugins/dream/estimate"> | undefined) =>
        before,
      queryFn: () => api.request("GET /api/plugins/dream/estimate", { query: { window: hours } }),
      queryKey: dreamKeys.estimate(hours),
      staleTime: 0,
    }),
  /** How often recent likes and discards liked each model's and LoRA's results. */
  likeRates: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/like-rates"),
      queryKey: dreamKeys.likeRates,
    }),
  /** Morning Picks, which Studio builds when first read after the background window. */
  morning: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/morning"),
      queryKey: dreamKeys.morning,
    }),
  /** Every account's checked Dream images by model; each check changes it, so each visit rereads it. */
  quality: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/quality"),
      queryKey: dreamKeys.quality,
      staleTime: 0,
    }),
  state: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/state"),
      queryKey: dreamKeys.state,
    }),
};
