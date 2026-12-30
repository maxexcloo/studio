import type { DreamFeedbackInput } from "../../../api/types.gen";

export type Verdict = "accept" | "dislike" | "like";
/** Not My Taste teaches Dream; Too Similar and Glitch only discard. */
export const REASONS = { glitch: "Glitch", taste: "Not My Taste", similar: "Too Similar" };
export type Reason = keyof typeof REASONS;
/** What a verdict sends: Dislike dislikes the result, Like likes it, and Accept keeps it, liked if it was double-tapped. */
export function feedback(verdict: Verdict, liked: boolean, reason?: Reason): DreamFeedbackInput {
  if (verdict === "dislike") return { action: "dislike", reason };
  return { action: verdict === "like" || liked ? "like" : "keep" };
}

export type Member = "dislike" | "keep" | "like" | "pass";
/**
 * What a verdict says of one result of a card with several, sent with the others once all are
 * judged: as `feedback`, but Too Similar and Glitch pass the result without disliking it.
 */
export function member(verdict: Verdict, liked: boolean, reason?: Reason): Member {
  if (verdict === "dislike")
    return reason === "similar" || reason === "glitch" ? "pass" : "dislike";
  return verdict === "like" || liked ? "like" : "keep";
}
