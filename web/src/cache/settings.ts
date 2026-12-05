// Settings' own queries: the account's sessions, and what administrators read about Studio. Events
// keep them current (cache/events.ts); none goes stale on a timer.
import { queryOptions } from "@tanstack/react-query";

import { api } from "../api/client.ts";

export const settingsKeys = {
  descriptions: ["settings", "descriptions"],
  diagnostics: ["settings", "diagnostics"],
  failed: ["settings", "failed"],
  legacySync: ["settings", "legacy-sync"],
  maintenance: ["settings", "maintenance"],
  owners: ["settings", "owners"],
  sessions: ["settings", "sessions"],
  usage: ["settings", "usage"],
  usageEvents: ["settings", "usage-events"],
} as const;

export const settingsQueries = {
  /** Gallery captions and similarity vectors: how many are missing or outdated. */
  descriptions: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/admin/gallery/descriptions", { signal }),
      queryKey: settingsKeys.descriptions,
    }),
  diagnostics: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/diagnostics", { signal }),
      queryKey: settingsKeys.diagnostics,
    }),
  /** Failed and cancelled work by account. */
  failed: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/admin/failed", { signal }),
      queryKey: settingsKeys.failed,
    }),
  /** The last sync of a live legacy Studio; Studio answers 404 when none is configured. */
  legacySync: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/admin/legacy-sync", { signal }),
      queryKey: settingsKeys.legacySync,
      retry: false,
    }),
  /** Schema versions and the unfinished work across every account. */
  maintenance: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/maintenance", { signal }),
      queryKey: settingsKeys.maintenance,
    }),
  /** Every account's gallery size and its last 30 days. */
  owners: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/gallery/owners", { signal }),
      queryKey: settingsKeys.owners,
    }),
  sessions: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/sessions", { signal }),
      queryKey: settingsKeys.sessions,
    }),
  /** One account's runs by day and model over the last `days` days. */
  usage: (owner: number, days: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/usage-statistics", {
          query: { days: String(days), owner: String(owner) },
          signal,
        }),
      queryKey: [...settingsKeys.usage, owner, days],
    }),
  /** Interface action counts, collected only while an administrator has them on. */
  usageEvents: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/admin/usage-events", { signal }),
      queryKey: settingsKeys.usageEvents,
    }),
};
