// Settings' own queries: the account's sessions, and what administrators read about Studio. Events
// keep them current (changes/events.ts); none goes stale on a timer.

import { api } from "../../api/client.ts";
import { queryOptions } from "./options.ts";

export const settingsKeys = {
  all: ["settings"],
  /** One person's own settings, as an administrator reads them from People. */
  account: (id: number, part: string) => ["admin", "account", id, part],
  assistant: ["settings", "assistant"],
  benchmarks: ["settings", "benchmarks"],
  cards: ["settings", "cards"],
  configuration: ["settings", "configuration"],
  descriptions: ["settings", "descriptions"],
  diagnostics: ["settings", "diagnostics"],
  jobs: ["settings", "jobs"],
  owners: ["settings", "owners"],
  pausedModels: ["settings", "pausedModels"],
  performance: ["settings", "performance"],
  /** Whether this browser takes notifications, which it says itself. */
  pushStatus: ["push-status"],
  radianceHistory: ["settings", "radianceHistory"],
  connections: ["settings", "connections"],
  connectionHealth: ["settings", "connectionHealth"],
  sessions: ["settings", "sessions"],
  update: ["settings", "update"],
  usage: ["settings", "usage"],
} as const;

export const settingsQueries = {
  /** Whether anyone is here, the model background work uses now and what the away model did today. */
  assistant: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/assistant"),
      queryKey: settingsKeys.assistant,
    }),
  /** The outside services Studio and its running plugins reach. */
  connections: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/connections"),
      queryKey: settingsKeys.connections,
      select: (r) => r.data ?? [],
    }),
  /** Whether each connection answers, asked afresh by Set Up Studio. */
  connectionHealth: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/connections/health"),
      queryKey: settingsKeys.connectionHealth,
      select: (r) => r.data ?? [],
      staleTime: 0,
    }),
  /** Stored benchmark results, and what Studio can run and is running. */
  benchmarks: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/benchmarks"),
      queryKey: settingsKeys.benchmarks,
      staleTime: 0,
    }),
  /** One stored benchmark result with its raw tool output, loaded on demand. */
  benchmarkDetails: (id: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/benchmarks/{id}", { params: { id: String(id) } }),
      queryKey: [...settingsKeys.benchmarks, id],
    }),
  /** The memory each of Radiance's accelerators has free now. */
  cards: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/cards"),
      queryKey: settingsKeys.cards,
      staleTime: 0,
    }),
  /** Studio's settings, each from studio.yaml, the app or its default. */
  configuration: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/settings"),
      queryKey: settingsKeys.configuration,
    }),
  /** Gallery captions and similarity vectors: how many are missing or outdated. */
  descriptions: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/gallery/descriptions"),
      queryKey: settingsKeys.descriptions,
    }),
  diagnostics: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/diagnostics"),
      queryKey: settingsKeys.diagnostics,
    }),
  /** Every account's unfinished work, then its failed and cancelled work still in the queue. */
  jobs: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/jobs"),
      queryKey: settingsKeys.jobs,
    }),
  /** Every account's gallery size and its last 30 days. */
  owners: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/gallery/owners"),
      queryKey: settingsKeys.owners,
    }),
  /** The models whose work waits after repeated failures. */
  pausedModels: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/paused-models"),
      queryKey: settingsKeys.pausedModels,
    }),
  /** How fast each model ran over the last `days` days; every request changes it, so each visit rereads it. */
  performance: (days: number) =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/performance", { query: { days: String(days) } }),
      queryKey: [...settingsKeys.performance, days],
      staleTime: 0,
    }),
  /** Radiance's fleet telemetry and recent /history series over `windowSeconds`. */
  radianceHistory: (windowSeconds: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/admin/radiance/history", {
          query: { window: String(windowSeconds) },
        }),
      queryKey: [...settingsKeys.radianceHistory, windowSeconds],
      staleTime: 0,
    }),
  sessions: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/sessions"),
      queryKey: settingsKeys.sessions,
    }),
  /** Standalone binary update status; fetched only when the deployment supports self-updates. */
  update: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/update"),
      queryKey: settingsKeys.update,
    }),
  /** What the account has made, its days counted in this browser's time zone; read again with usage. */
  stats: () =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/stats", {
          query: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        }),
      queryKey: [...settingsKeys.usage, "stats"],
    }),
  /** One account's runs, or everyone's without one, by day and model over the last `days` days. */
  usage: (owner: number | undefined, days: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/usage-statistics", {
          query: { days: String(days), owner: owner === undefined ? undefined : String(owner) },
        }),
      queryKey: [...settingsKeys.usage, owner, days],
    }),
};
