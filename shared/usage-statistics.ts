export const usageDays = 30;
export const usageStatisticsSetting = "STUDIO_USAGE_STATISTICS";

const suggestionSurfaces = ["animate", "composer", "draft", "dream", "viewer"] as const;
export type SuggestionUsageSurface = (typeof suggestionSurfaces)[number];

export const usageWaits = ["under-1s", "1-to-5s", "5-to-15s", "15s-plus"] as const;
export type UsageWait = (typeof usageWaits)[number];

export type UsageEvent =
  | {
      action: "suggestions-opened";
      surface: SuggestionUsageSurface;
      outcome: "ready" | "unavailable";
      wait: UsageWait;
    }
  | {
      action: "suggestion-picked";
      surface: SuggestionUsageSurface;
      outcome: "selected";
      wait: "none";
    }
  | {
      action: "composer-submitted";
      surface: "composer" | "iteration";
      outcome: "accepted" | "failed";
      wait: UsageWait;
    };

export type UsageTotal = UsageEvent & { count: number };

export function isUsageEvent(value: unknown): value is UsageEvent {
  if (!value || typeof value !== "object") return false;
  const keys = Object.keys(value);
  if (
    keys.length !== 4 ||
    !keys.every((key) => ["action", "surface", "outcome", "wait"].includes(key))
  )
    return false;
  const { action, surface, outcome, wait } = value as UsageEvent;
  switch (action) {
    case "suggestions-opened":
      return (
        suggestionSurfaces.includes(surface) &&
        (outcome === "ready" || outcome === "unavailable") &&
        usageWaits.includes(wait)
      );
    case "suggestion-picked":
      return suggestionSurfaces.includes(surface) && outcome === "selected" && wait === "none";
    case "composer-submitted":
      return (
        (surface === "composer" || surface === "iteration") &&
        (outcome === "accepted" || outcome === "failed") &&
        usageWaits.includes(wait)
      );
    default:
      return false;
  }
}

export function usageWait(ms: number): UsageWait {
  if (ms < 1_000) return "under-1s";
  if (ms < 5_000) return "1-to-5s";
  if (ms < 15_000) return "5-to-15s";
  return "15s-plus";
}
