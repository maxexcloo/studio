import type { DreamFeedbackInput } from "studio-web/types";

import { type PassReason, isMulti, memberName } from "./cards.ts";
import type { DeckCard } from "./deck.ts";

export type DeckVerdict = "pass" | "like" | "accept";

/** Where the top card stood when judged, so Undo or a failure puts it back as it was. */
export type CardState = { side: number; picked: number[]; liked: number[] };

/**
 * A judgement: a verdict, or More Like This and Variations, which keep a single result and ask
 * for more of it.
 */
export type Judgement = CardState & {
  card: DeckCard;
  action: DeckVerdict | "more" | "variations";
  reason?: PassReason;
};

const sorted = (members: number[]) => [...members].sort((a, b) => a - b);

const name = (card: DeckCard, index: number) =>
  memberName(card.kind === "pair" ? "pair" : "set", index);

/**
 * The verdicts' names for the card as it stands. Picks narrow Accept and Like to the picked
 * members; without picks Accept keeps every member and Like rates the one shown. Once a side is
 * liked on its own, Pass passes only the rest.
 */
export function verdictNames(
  card: DeckCard,
  side: number,
  picked: number[],
  liked: number[] = [],
): Record<DeckVerdict, string> {
  if (!isMulti(card))
    return { pass: card.kind === "library" ? "Dislike" : "Pass", like: "Like", accept: "Accept" };
  const count = card.members.length;
  const every = count === 2 ? "Both" : "All";
  const names = (members: number[]) =>
    members.length === count
      ? every
      : sorted(members)
          .map((index) => name(card, index))
          .join(" & ");
  return {
    pass: liked.length ? "Pass Rest" : `Pass ${every}`,
    like: `Like ${names(picked.length ? picked : [side])}`,
    accept: `Accept ${picked.length ? names(picked) : every}`,
  };
}

/** What each verdict does to the card as it stands, for its tooltip. */
export function verdictDescriptions(card: DeckCard, picked: number[], liked: number[]) {
  const rating = card.kind === "library";
  const multi = isMulti(card);
  return {
    pass: liked.length
      ? "Keep the Liked & Pass the Rest"
      : passTakesReason(card)
        ? "Hold to Add a Reason"
        : rating
          ? "Rate Disliked"
          : "Dislike Every Image",
    like: rating
      ? "Rate Liked"
      : !multi
        ? "Keep, Like and Teach Dream"
        : picked.length
          ? "Keep & Like the Picked, Pass the Rest"
          : card.kind === "pair"
            ? "Keep & Like the Side Shown, Pass the Rest"
            : "Keep the Set & Like the Image Shown",
    accept: rating
      ? "Keep Unrated"
      : !multi
        ? "Keep Unrated and Teach Dream"
        : picked.length
          ? "Keep the Picked & Pass the Rest"
          : "Keep Every Image Unrated",
  } satisfies Record<DeckVerdict, string>;
}

/** Whether Pass on this card can carry a reason (held, or from its menu). */
export const passTakesReason = (card: DeckCard) => card.kind === "dream" || card.kind === "pair";

/**
 * What a Dream verdict sends. Pass passes the whole card. Accept keeps the picks and passes the
 * rest, or keeps everything when nothing is picked. Like keeps and likes the picks, passing the
 * rest; with nothing picked it likes the side shown, keeping only that side of a comparison and
 * the whole set. Sides liked on their own stay liked whatever the verdict, so Pass passes only the
 * rest.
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
    if (action === "pass") return { action: "pass", ...(reason && { reason }) };
    return { action: action === "like" ? "love" : "keep" };
  }
  if (action === "pass" && !liked.length)
    return card.kind === "pair" ? { action: "neither", ...(reason && { reason }) } : { action };
  const all = card.members.map((_, index) => index);
  const chosen =
    action === "pass"
      ? []
      : picked.length
        ? picked
        : action === "like" && card.kind === "pair"
          ? [side]
          : all;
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
  return { action: "members", members };
}
