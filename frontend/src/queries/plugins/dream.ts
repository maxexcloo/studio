// What the rest of Studio reads of Dream, and its cache keys: Chat and the item menus its projects,
// every LoRA list its like rates, and Taste, beside which its suggestions show, its inbox.
import { api } from "../../api/client";
import { queryOptions } from "../../data/cache/options";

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
  quality: ["plugin", "dream", "quality"],
  project: (id: number) => ["plugin", "dream", "projects", id] as const,
  projects: ["plugin", "dream", "projects"],
  results: (id: number) => ["plugin", "dream", "projects", id, "results"] as const,
  sources: (id: number) => ["plugin", "dream", "projects", id, "sources"] as const,
  state: ["plugin", "dream", "state"],
} as const;

export const dreamQueries = {
  /** How often recent likes and discards liked each model's and LoRA's results. */
  likeRates: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/like-rates"),
      queryKey: dreamKeys.likeRates,
    }),
  /** The chats attached to projects. */
  chats: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/chats"),
      queryKey: dreamKeys.chats,
    }),
  inbox: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/inbox", { query: { status: "pending" } }),
      queryKey: dreamKeys.inbox,
    }),
  projects: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/projects"),
      queryKey: dreamKeys.projects,
    }),
};
