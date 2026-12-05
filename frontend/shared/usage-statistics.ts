const suggestionSurfaces = ["animate", "composer", "draft", "dream", "viewer"] as const;
export type SuggestionUsageSurface = (typeof suggestionSurfaces)[number];

const usageWaits = ["under-1s", "1-to-5s", "5-to-15s", "15s-plus"] as const;
type UsageWait = (typeof usageWaits)[number];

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

export function usageWait(ms: number): UsageWait {
  if (ms < 1_000) return "under-1s";
  if (ms < 5_000) return "1-to-5s";
  if (ms < 15_000) return "5-to-15s";
  return "15s-plus";
}
