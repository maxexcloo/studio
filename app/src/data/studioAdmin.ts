// Studio-wide administration: Where Work Runs, Dream Policy, usage statistics, and the gallery's
// description passes and failed items. Each change refetches what it touched once it settles;
// the settings.work and descriptions.progress events carry other changes as they happen.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, queries, StudioError, useStudioEvent } from "studio-web";
import type {
  DreamPolicy,
  GalleryStatus,
  StoreUsageRecord,
  StoreWorkDefaults,
} from "studio-web/types";

export type Work = StoreWorkDefaults;
export type Policy = DreamPolicy;

const keys = {
  descriptions: ["admin", "descriptions"],
  failed: ["admin", "failed"],
  policy: ["admin", "dream-policy"],
  usageEvents: ["admin", "usage-events"],
  usageStatistics: (owner: number, days: number) => ["admin", "usage", owner, days],
  work: ["settings", "work"],
} as const;

/** Reads one admin route; `enabled` keeps it from loading until its page opens. */
const read = <T>(
  queryKey: readonly unknown[],
  queryFn: (signal: AbortSignal) => Promise<T>,
  enabled = true,
) => ({ enabled, queryFn: ({ signal }: { signal: AbortSignal }) => queryFn(signal), queryKey });

/** A change whose answer is the new state, written straight into its query. */
function useWrite<T, R>(queryKey: readonly unknown[], run: (input: T) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => client.invalidateQueries({ queryKey }),
    onSuccess: (saved) => client.setQueryData(queryKey, saved),
  });
}

export function useWork() {
  const client = useQueryClient();
  useStudioEvent("settings.work", ({ work }) => client.setQueryData(keys.work, work));
  const current = useQuery(
    read(keys.work, (signal) => api.request("GET /api/settings/work", { signal })),
  );
  const save = useWrite(keys.work, (body: Work) => api.request("PUT /api/admin/work", { body }));
  return { current, save };
}

export function useDreamPolicy() {
  const current = useQuery(
    read(keys.policy, (signal) => api.request("GET /api/plugins/dream/policy", { signal })),
  );
  const save = useWrite(keys.policy, (body: Policy) =>
    api.request("PUT /api/plugins/dream/policy", { body }),
  );
  return { current, save };
}

/** Interface action counts, collected only while an administrator has them switched on. */
export function useUsageEvents() {
  const current = useQuery(
    read(keys.usageEvents, (signal) => api.request("GET /api/admin/usage-events", { signal })),
  );
  const toggle = useWrite(keys.usageEvents, (enabled: boolean) =>
    api.request("PUT /api/admin/usage-events", { body: { enabled } }),
  );
  const clear = useWrite(keys.usageEvents, () => api.request("DELETE /api/admin/usage-events"));
  return { clear, current, toggle };
}

/** One account's runs by day and model over the last `days` days. */
export const useUsageStatistics = (owner: number | undefined, days: number) =>
  useQuery({
    enabled: owner !== undefined,
    queryFn: ({ signal }) =>
      api.request("GET /api/usage-statistics", {
        query: { days: String(days), owner: String(owner) },
        signal,
      }),
    queryKey: keys.usageStatistics(owner ?? 0, days),
  });

export type ModelUsage = Omit<StoreUsageRecord, "day">;

/** Per-day rows summed by model and kind, busiest first. */
export function usageByModel(rows: StoreUsageRecord[]): ModelUsage[] {
  const totals = new Map<string, ModelUsage>();
  for (const { day: _, ...row } of rows) {
    const key = `${row.kind}\n${row.model}`;
    const total = totals.get(key);
    if (!total) totals.set(key, { ...row });
    else
      for (const field of ["completed", "failed", "milliseconds", "outputs"] as const)
        total[field] += row[field];
  }
  return [...totals.values()].sort(
    (a, b) => b.outputs - a.outputs || a.model.localeCompare(b.model),
  );
}

/** Captions and similarity vectors: how many are missing or outdated, and a pass to redo them. */
export function useDescriptions() {
  const client = useQueryClient();
  const write = (status: GalleryStatus) => client.setQueryData(keys.descriptions, status);
  useStudioEvent("descriptions.progress", write);
  const current = useQuery({
    ...read(keys.descriptions, (signal) =>
      api.request("GET /api/admin/gallery/descriptions", { signal }),
    ),
    retry: (count, error) => !unset(error) && count < 3,
  });
  const run = useMutation({
    mutationFn: (scope: "all" | "missing" | "outdated") =>
      api.request("POST /api/admin/gallery/descriptions", { body: { scope } }),
    onSuccess: write,
  });
  return { current, run, unset: unset(current.error) };
}

/** Studio answers 409 when the gallery has no vision or embedding model to describe with. */
const unset = (error: unknown) => error instanceof StudioError && error.status === 409;

/** Failed and cancelled work by account, cleared for every account at once. */
export function useFailedItems() {
  const current = useQuery(
    read(keys.failed, (signal) => api.request("GET /api/admin/failed", { signal })),
  );
  const client = useQueryClient();
  const clear = useMutation({
    mutationFn: () => api.request("DELETE /api/admin/failed"),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: keys.failed });
      void client.invalidateQueries({ queryKey: queries.failedJobs().queryKey });
    },
  });
  return { clear, current };
}
