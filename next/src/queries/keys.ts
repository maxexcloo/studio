import type { StudioRoutes } from "studio-web/types";

export type MediaFilter = Omit<StudioRoutes["GET /api/media"]["query"], "cursor" | "limit">;

/** Query keys, as in studio-web's cache/queries.ts; each root key has one owner in queries/. */
export const keys = {
  admin: ["admin"],
  appSettings: ["app-settings"],
  chat: (id: string) => ["chat", id],
  chats: (q = "") => ["chats", q],
  cloudModels: ["cloud-models"],
  cloudUsage: ["cloud-usage"],
  collections: ["collections"],
  comparison: (id: number) => ["comparison", id],
  comparisons: ["comparisons"],
  deployment: ["deployment"],
  derived: (id: number) => ["item", id, "derived"],
  dream: ["dream"],
  facets: (filter: MediaFilter) => ["gallery-facets", filter],
  item: (id: number) => ["item", id],
  library: (kind: string) => ["library", kind],
  me: ["me"],
  media: (filter: MediaFilter) => ["media", filter],
  mediaLists: ["media"],
  models: ["models"],
  notifications: ["notifications"],
  preferences: ["preferences"],
  previews: ["previews"],
  queue: ["queue"],
  queueJobs: ["queue-jobs"],
  services: ["services"],
  sessions: ["sessions"],
  timeline: (filter: MediaFilter) => ["gallery-timeline", filter],
  versions: (id: number) => ["item", id, "versions"],
  views: ["views"],
} as const;
