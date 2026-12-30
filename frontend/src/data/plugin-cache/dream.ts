// Dream's cache keys, and the reads more than Dream's pages make: its projects for Chat and the item
// menus, its like rates for every LoRA list, and its inbox beside Taste's suggestions.
import { api } from "../../api/client.ts";
import { queryOptions } from "../cache/options.ts";

// Every key starts with ["plugin", "dream"], so one invalidation of `all` refreshes Dream.
export const dreamKeys = {
  all: ["plugin", "dream"],
  cards: ["plugin", "dream", "cards"],
  /** One deck's cards, by what it is narrowed to and its order. */
  deck: (view: readonly string[]) => ["plugin", "dream", "cards", ...view],
  chats: ["plugin", "dream", "chats"],
  changes: (id: number) => ["plugin", "dream", "projects", id, "changes"] as const,
  count: ["plugin", "dream", "count"],
  deletedProjects: ["plugin", "dream", "projects", "deleted"],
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
