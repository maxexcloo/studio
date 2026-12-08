import { api } from "studio-web";
import type { StoreUsageEventInput } from "studio-web/types";

/** Where a suggestion was picked, as Settings › About › Interface Usage names it. */
export type SuggestionSurface = "animate" | "composer" | "viewer";

/**
 * Counts an interface action. Studio keeps the count only while an administrator collects usage
 * statistics, and never records who acted.
 */
function record(event: StoreUsageEventInput) {
  void api.request("POST /api/usage-events", { body: event }).catch(() => {});
}

/** Records how long `work` took, as Interface Usage buckets it, and whether it succeeded. */
function timed(
  work: Promise<unknown>,
  event: Omit<StoreUsageEventInput, "outcome" | "wait">,
  outcomes: [ok: string, failed: string],
) {
  const started = performance.now();
  const settle = (outcome: string) => {
    const seconds = (performance.now() - started) / 1000;
    const wait =
      seconds < 1 ? "under-1s" : seconds < 5 ? "1-to-5s" : seconds < 15 ? "5-to-15s" : "15s-plus";
    record({ ...event, outcome, wait });
  };
  work.then(
    () => settle(outcomes[0]),
    () => settle(outcomes[1]),
  );
}

export function recordPick(surface: SuggestionSurface) {
  record({ action: "suggestion-picked", outcome: "selected", surface, wait: "none" });
}

/** Counts a suggestions menu opening, by how long its suggestions took to arrive. */
export const recordOpened = (surface: SuggestionSurface, loaded: Promise<unknown>) =>
  timed(loaded, { action: "suggestions-opened", surface }, ["ready", "unavailable"]);

/** Counts a composer run sent, from a result (iteration) or fresh, by how long Studio took. */
export const recordSubmit = (iteration: boolean, sent: Promise<unknown>) =>
  timed(sent, { action: "composer-submitted", surface: iteration ? "iteration" : "composer" }, [
    "accepted",
    "failed",
  ]);
