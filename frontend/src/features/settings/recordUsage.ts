import { api } from "studio-web";

/** Where a suggestion was picked, as Settings › About › Interface Usage names it. */
export type SuggestionSurface = "animate" | "composer" | "viewer";

/**
 * Counts a picked suggestion. Studio keeps the count only while an administrator collects usage
 * statistics, and never records who picked it.
 */
export function recordPick(surface: SuggestionSurface) {
  void api
    .request("POST /api/usage-events", {
      body: { action: "suggestion-picked", outcome: "selected", surface, wait: "none" },
    })
    .catch(() => {});
}
