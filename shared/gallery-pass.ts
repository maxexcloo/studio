/**
 * What a pass redoes: every item, items whose work is missing or from older rules, or only missing
 * ones. The work's `wanted` decides what each means for it.
 */
export const passScopes = ["all", "outdated", "missing"] as const;
export type PassScope = (typeof passScopes)[number];

/** Status returned for an administrator's pass over idle gallery work. */
export interface PassStatus {
  state: "ready" | "running" | "waiting" | "stopped" | "finished" | "unavailable";
  /** Whether a pass is under way (also while it waits or is unavailable). */
  active: boolean;
  /** Another pass is using the worker. */
  blocked?: boolean;
  /** Why the work can't run now; empty when it can. */
  reason: string;
  done: number;
  failed: number;
  remaining: number;
  total: number;
  /** The scope of the latest pass, which `remaining` counts. */
  scope: PassScope;
  /** Items each scope's pass would take now. */
  scopes: Record<PassScope, number>;
  /** The same counts by account when reading the all-account pass. */
  ownerScopes?: Record<string, Record<PassScope, number>>;
  /** Items a minute over the pass's recent ones, 0 until there are two. */
  perMinute: number;
  /** Seconds left at that rate, null while unknown. */
  etaSeconds: number | null;
  startedAt: string;
  endedAt: string;
}
