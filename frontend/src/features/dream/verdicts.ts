import { letter } from "../../../../shared/compare.ts";
import {
  type DreamPassReason,
  type PairVerdict,
  dreamPairSides,
} from "../../../../shared/dream.ts";
import type { Verdict } from "./choices";
import type { DeckCard, PairDeckCard } from "./deck.ts";
import type { SetOverrides } from "./queries";

export type DeckVerdict = "pass" | "like" | "accept";
type SingleCard = Exclude<DeckCard, PairDeckCard>;

/** A judgement as the server takes it, with the side and picks Undo puts back. */
export type Judgement = (
  | { card: SingleCard; verdict: Verdict; likedId?: string; overrides?: SetOverrides }
  | { card: PairDeckCard; verdict: PairVerdict }
) & { passReason?: DreamPassReason; superLike?: true; side?: number; picked?: number[] };

/** A comparison's sides go by letter, a set's members by number. */
export const memberName = (card: DeckCard, index: number) =>
  card.kind === "pair" ? letter(index) : String(index + 1);

const sorted = (members: number[]) => [...members].sort((a, b) => a - b);

/**
 * The verdicts' names for the card as it stands. Picks narrow Accept and Like to the picked
 * members; without picks Accept keeps every member and Like rates the one shown.
 */
export function verdictNames(
  card: DeckCard,
  side: number,
  picked: number[],
  quickRating = false,
): Record<DeckVerdict, string> {
  if (card.kind !== "pair" && card.kind !== "set")
    return { pass: quickRating ? "Dislike" : "Pass", like: "Like", accept: "Accept" };
  const every = card.items.length === 2 ? "Both" : "All";
  const names = (members: number[]) =>
    members.length === card.items.length
      ? every
      : sorted(members)
          .map((index) => memberName(card, index))
          .join(" & ");
  return {
    pass: `Pass ${every}`,
    like: `Like ${names(picked.length ? picked : [side])}`,
    accept: `Accept ${picked.length ? names(picked) : every}`,
  };
}

/** Whether Pass on this card can carry a reason (held, or from its menu). */
export const passTakesReason = (card: DeckCard, quickRating = false) =>
  !quickRating && card.kind !== "set";

/**
 * What a verdict sends. Pass passes the whole card. Accept keeps the picks and passes the rest, or
 * keeps everything when nothing is picked. Like keeps and rates the picks, passing the rest; with
 * nothing picked it rates the side shown, keeping only that side of a comparison and the whole set.
 */
export function deckJudgement(
  card: DeckCard,
  verdict: DeckVerdict,
  {
    side = 0,
    picked = [],
    quickRating = false,
    reason,
  }: { side?: number; picked?: number[]; quickRating?: boolean; reason?: DreamPassReason },
): Judgement {
  const restore = { side, picked };
  const passReason =
    verdict === "pass" && passTakesReason(card, quickRating) ? (reason ?? "skip") : undefined;
  if (card.kind === "pair") {
    const sides = (members: number[]) =>
      sorted(members)
        .map((index) => dreamPairSides[index])
        .join("") as PairVerdict;
    if (verdict === "pass") return { card, verdict: "neither", passReason, ...restore };
    if (verdict === "accept")
      return {
        card,
        verdict: picked.length && picked.length < card.items.length ? sides(picked) : "both",
        ...restore,
      };
    return { card, verdict: sides(picked.length ? picked : [side]), superLike: true, ...restore };
  }
  if (card.kind === "set") {
    if (verdict === "pass") return { card, verdict: "discard", ...restore };
    const rated = picked.length ? sorted(picked)[0] : side;
    const overrides: SetOverrides = {};
    if (picked.length)
      card.items.forEach((item, index) => {
        if (!picked.includes(index)) overrides[item.id] = "discard";
        else if (verdict === "like" && index !== rated) overrides[item.id] = "like";
      });
    return {
      card,
      verdict: verdict === "like" ? "like" : "keep",
      ...(verdict === "like" && { likedId: card.items[rated].id }),
      ...(Object.keys(overrides).length && { overrides }),
      ...restore,
    };
  }
  if (verdict === "pass") return { card, verdict: "discard", passReason, ...restore };
  if (verdict === "accept") return { card, verdict: "keep", ...restore };
  return { card, verdict: "like", ...(card.kind === "dream" && { superLike: true }), ...restore };
}
