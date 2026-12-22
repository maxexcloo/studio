// Settings' own queries: the account's sessions, and what administrators read about Studio. Events
// keep them current (cache/events.ts); none goes stale on a timer.

import { api } from "../../api/client.ts";
import { queryOptions } from "./options.ts";

export const settingsKeys = {
  assistant: ["settings", "assistant"],
  benchmarks: ["settings", "benchmarks"],
  cards: ["settings", "cards"],
  configuration: ["settings", "configuration"],
  descriptions: ["settings", "descriptions"],
  diagnostics: ["settings", "diagnostics"],
  jobs: ["settings", "jobs"],
  maintenance: ["settings", "maintenance"],
  owners: ["settings", "owners"],
  pausedModels: ["settings", "pausedModels"],
  performance: ["settings", "performance"],
  problems: ["settings", "problems"],
  sessions: ["settings", "sessions"],
  usage: ["settings", "usage"],
} as const;

export const settingsQueries = {
  /** Whether anyone is here, the model background work uses now and what the away model did today. */
  assistant: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/assistant"),
      queryKey: settingsKeys.assistant,
    }),
  /** Stored benchmark results, and what Studio can run and is running. */
  benchmarks: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/benchmarks"),
      queryKey: settingsKeys.benchmarks,
      staleTime: 0,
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
  /** Schema versions and the unfinished work across every account. */
  maintenance: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/maintenance"),
      queryKey: settingsKeys.maintenance,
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
  /** Open problem reports submitted for administrator triage. */
  problems: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/admin/problems"),
      queryKey: settingsKeys.problems,
      staleTime: 0,
    }),
  sessions: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/sessions"),
      queryKey: settingsKeys.sessions,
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
