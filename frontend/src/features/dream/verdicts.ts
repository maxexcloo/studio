import type { DreamFeedbackInput } from "studio-web/types";

import { type DislikeReason, isMulti, memberName } from "./cards.ts";
import type { DeckCard } from "./deck.ts";

/**
 * A deck's three answers. Keep is Accept on a Dream card, which keeps its results unrated, and
 * Skip under Gallery Review, which leaves the item unrated and moves on.
 */
export type DeckVerdict = "dislike" | "like" | "keep";

/** Where the top card stood when judged, so Undo or a failure puts it back as it was. */
export type CardState = { side: number; picked: number[]; liked: number[] };

/**
 * A judgement: a verdict, or More Like This and Variations, which keep a single result and ask
 * for more of it.
 */
export type Judgement = CardState & {
  card: DeckCard;
  action: DeckVerdict | "more" | "variations";
  reason?: DislikeReason;
};

const sorted = (members: number[]) => [...members].sort((a, b) => a - b);

/** The third answer's name: Skip under Gallery Review, Accept on a Dream card. */
export const keepName = (card: DeckCard): "Accept" | "Skip" =>
  card.kind === "library" ? "Skip" : "Accept";

/**
 * The verdicts' names for the card as it stands. Picks narrow Accept and Like to the picked
 * members; without picks Accept keeps every member and Like rates the one shown. Once a side is
 * liked on its own, Dislike dislikes only the rest.
 */
export function verdictNames(
  card: DeckCard,
  side: number,
  picked: number[],
  liked: number[] = [],
): Record<DeckVerdict, string> {
  if (!isMulti(card)) return { dislike: "Dislike", like: "Like", keep: keepName(card) };
  const count = card.members.length;
  const every = count === 2 ? "Both" : "All";
  const names = (members: number[]) =>
    members.length === count ? every : sorted(members).map(memberName).join(" & ");
  return {
    dislike: liked.length ? "Dislike Rest" : `Dislike ${every}`,
    like: `Like ${names(picked.length ? picked : [side])}`,
    keep: `Accept ${picked.length ? names(picked) : every}`,
  };
}

/** What each verdict does to the card as it stands, for its tooltip. */
export function verdictDescriptions(card: DeckCard, picked: number[], liked: number[]) {
  const rating = card.kind === "library";
  const multi = isMulti(card);
  return {
    dislike: liked.length ? "Keep the Liked & Dislike the Rest" : "Hold to Add a Reason",
    like: rating
      ? "Rate Liked"
      : !multi
        ? "Keep, Like and Teach Dream"
        : picked.length
          ? "Keep & Like the Picked, Discard the Rest"
          : "Keep the Set & Like the Image Shown",
    keep: rating
      ? "Leave Unrated"
      : !multi
        ? "Keep Unrated and Teach Dream"
        : picked.length
          ? "Keep the Picked & Discard the Rest"
          : "Keep Every Image Unrated",
  } satisfies Record<DeckVerdict, string>;
}

/** Whether Dislike on this card can carry one of Dream's reasons (held, or from its menu). */
export const takesDreamReason = (card: DeckCard) => card.kind === "dream";

/**
 * What a Dream verdict sends. Dislike dislikes the whole card. Accept keeps the picks and discards
 * the rest, or keeps everything when nothing is picked. Like keeps and likes the picks, discarding
 * the rest; with nothing picked it likes the member shown and keeps the whole set. Members liked on
 * their own stay liked whatever the verdict, so Dislike dislikes only the rest.
 */
export function dreamFeedback({
  card,
  action,
  side,
  picked,
  liked,
  reason,
}: Judgement): DreamFeedbackInput {
  if (!isMulti(card)) {
    if (action === "dislike") return { action, ...(reason && { reason }) };
    return { action: action === "like" ? "like" : "keep" };
  }
  if (action === "dislike" && !liked.length) return { action };
  const all = card.members.map((_, index) => index);
  const chosen = action === "dislike" ? [] : picked.length ? picked : all;
  const loved = new Set([
    ...liked,
    ...(action === "like" ? (picked.length ? picked : [side]) : []),
  ]);
  const members = Object.fromEntries(
    card.members.map((member, index) => [
      member.id,
      loved.has(index) ? "like" : chosen.includes(index) ? "keep" : "pass",
    ]),
  );
  if (Object.values(members).every((choice) => choice === "keep")) return { action: "keep" };
  // A plain Dislike's reason, so the rest are disliked rather than only discarded.
  return { action: "members", members, ...(action === "dislike" && { reason: "skip" }) };
}
