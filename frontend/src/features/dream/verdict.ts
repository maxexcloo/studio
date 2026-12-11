import type { DreamFeedbackInput } from "../../api/types.gen";

export type Verdict = "accept" | "dislike" | "like";
/** Not My Taste teaches Dream; Too Similar and Glitch only discard. */
export const REASONS = { taste: "Not My Taste", similar: "Too Similar", glitch: "Glitch" };
export type Reason = keyof typeof REASONS;
/** A take's marks while the card is judged: picked to keep, or liked on its own. */
export type Mark = { selected?: boolean; liked?: boolean };

/**
 * What a verdict sends. Dislike dislikes the whole card, or only the rest once takes are liked.
 * Accept keeps the picks and discards the rest, or keeps every take when none is picked. Like
 * keeps and likes the picks, or the take shown when none is picked. Takes liked on their own stay
 * liked whatever the verdict.
 */
export function feedback(
  ids: number[],
  verdict: Verdict,
  shown: number,
  marks: Record<number, Mark>,
  reason?: Reason,
): DreamFeedbackInput {
  const liked = ids.filter((id) => marks[id]?.liked);
  if (verdict === "dislike" && (ids.length === 1 || !liked.length))
    return { action: "dislike", reason };
  if (ids.length === 1) return { action: verdict === "like" || liked.length ? "like" : "keep" };
  const picked = ids.filter((id) => marks[id]?.selected);
  const loved = new Set(liked);
  if (verdict === "like") for (const id of picked.length ? picked : [ids[shown]]) loved.add(id);
  const kept = verdict === "dislike" ? [] : picked.length ? picked : ids;
  const members = Object.fromEntries(
    ids.map((id) => [id, loved.has(id) ? "like" : kept.includes(id) ? "keep" : "pass"]),
  );
  if (Object.values(members).every((m) => m === "keep")) return { action: "keep" };
  return {
    action: "members",
    members,
    reason: verdict === "dislike" ? (reason ?? "skip") : undefined,
  };
}
