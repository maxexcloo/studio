import type { DreamFeedbackInput } from "../../api/types.gen";

export type Verdict = "accept" | "dislike" | "like";
/** Not My Taste teaches Dream; Too Similar and Glitch only discard. */
export const REASONS = { taste: "Not My Taste", similar: "Too Similar", glitch: "Glitch" };
export type Reason = keyof typeof REASONS;
/** What a verdict sends: Dislike dislikes the result, Like likes it, and Accept keeps it, liked if it was double-tapped. */
export function feedback(verdict: Verdict, liked: boolean, reason?: Reason): DreamFeedbackInput {
  if (verdict === "dislike") return { action: "dislike", reason };
  return { action: verdict === "like" || liked ? "like" : "keep" };
}
