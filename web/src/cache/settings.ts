// Settings' own queries: the account's sessions, and what administrators read about Studio. Events
// keep them current (cache/events.ts); none goes stale on a timer.

import { api } from "../api/client.ts";
import { queryOptions } from "./options.ts";

export const settingsKeys = {
  configuration: ["settings", "configuration"],
  descriptions: ["settings", "descriptions"],
  diagnostics: ["settings", "diagnostics"],
  failed: ["settings", "failed"],
  jobs: ["settings", "jobs"],
  maintenance: ["settings", "maintenance"],
  owners: ["settings", "owners"],
  sessions: ["settings", "sessions"],
  usage: ["settings", "usage"],
  usageEvents: ["settings", "usage-events"],
} as const;

export const settingsQueries = {
  /** Studio's settings, each from studio.yaml, the app or its default. */
  configuration: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/admin/settings", { signal }),
      queryKey: settingsKeys.configuration,
    }),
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
  /** Every account's unfinished work, then its failed and cancelled work still in the queue. */
  jobs: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/admin/jobs", { signal }),
      queryKey: settingsKeys.jobs,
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
  /** One account's runs, or everyone's without one, by day and model over the last `days` days. */
  usage: (owner: number | undefined, days: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/usage-statistics", {
          query: { days: String(days), owner: owner === undefined ? undefined : String(owner) },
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
