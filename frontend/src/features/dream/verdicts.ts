import { letter } from "../../../../shared/compare.ts";
import {
  type DreamPairSide,
  type DreamPassReason,
  type PairVerdict,
  dreamPairSides,
} from "../../../../shared/dream.ts";
import type { Verdict } from "./choices";
import type { DeckCard, PairDeckCard } from "./deck.ts";
import type { SetOverrides } from "./queries";

export type DeckVerdict = "pass" | "like" | "accept";
export type MemberRating = { side: number; verdict: DeckVerdict };
type SingleCard = Exclude<DeckCard, PairDeckCard>;

/** A judgement as the server takes it, with the side, picks and side Likes Undo puts back. */
export type Judgement = (
  | { card: SingleCard; verdict: Verdict; likedId?: string; overrides?: SetOverrides }
  | { card: PairDeckCard; verdict: PairVerdict; likedSides?: DreamPairSide[] }
) & {
  passReason?: DreamPassReason;
  superLike?: true;
  side?: number;
  picked?: number[];
  liked?: number[];
  memberRatings?: MemberRating[];
};

/** A comparison's sides go by letter, a set's members by number. */
export const memberName = (card: DeckCard, index: number) =>
  card.kind === "pair" ? letter(index) : String(index + 1);

const sorted = (members: number[]) => [...members].sort((a, b) => a - b);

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
  if (card.kind !== "pair" && card.kind !== "set")
    return { pass: card.kind === "library" ? "Dislike" : "Pass", like: "Like", accept: "Accept" };
  const every = card.items.length === 2 ? "Both" : "All";
  const names = (members: number[]) =>
    members.length === card.items.length
      ? every
      : sorted(members)
          .map((index) => memberName(card, index))
          .join(" & ");
  return {
    pass: liked.length ? "Pass Rest" : `Pass ${every}`,
    like: `Like ${names(picked.length ? picked : [side])}`,
    accept: `Accept ${picked.length ? names(picked) : every}`,
  };
}

/** Compile individual choices into the same judgement as a selective set or comparison. */
export function memberJudgement(card: DeckCard, ratings: MemberRating[]) {
  const latest = new Map(ratings.map(({ side, verdict }) => [side, verdict]));
  const picked = [...latest].flatMap(([side, verdict]) => (verdict === "pass" ? [] : [side]));
  const liked = [...latest].flatMap(([side, verdict]) => (verdict === "like" ? [side] : []));
  return deckJudgement(card, picked.length ? "accept" : "pass", { picked, liked });
}

/** Whether Pass on this card can carry a reason (held, or from its menu). */
export const passTakesReason = (card: DeckCard) => card.kind !== "set" && card.kind !== "library";

/**
 * What a verdict sends. Pass passes the whole card. Accept keeps the picks and passes the rest, or
 * keeps everything when nothing is picked. Like keeps and rates the picks, passing the rest; with
 * nothing picked it rates the side shown, keeping only that side of a comparison and the whole set.
 * Sides liked on their own stay kept and liked whatever the verdict, so Pass passes only the rest.
 */
export function deckJudgement(
  card: DeckCard,
  verdict: DeckVerdict,
  {
    side = 0,
    picked = [],
    liked = [],
    reason,
  }: { side?: number; picked?: number[]; liked?: number[]; reason?: DreamPassReason },
): Judgement {
  const restore = { side, picked, ...(liked.length && { liked }) };
  const passReason =
    verdict === "pass" && passTakesReason(card) && !liked.length ? (reason ?? "skip") : undefined;
  if (card.kind === "pair") {
    const all = card.items.map((_, index) => index);
    const sides = (members: number[]) =>
      sorted(members)
        .map((index) => dreamPairSides[index])
        .join("") as PairVerdict;
    if (liked.length) {
      const chosen =
        verdict === "pass" ? [] : picked.length ? picked : verdict === "like" ? [side] : all;
      const kept = [...new Set([...chosen, ...liked])];
      const rated = verdict === "like" ? kept : liked;
      return {
        card,
        verdict: sides(kept),
        likedSides: sorted(rated).map((index) => dreamPairSides[index]),
        ...restore,
      };
    }
    if (verdict === "pass") return { card, verdict: "neither", passReason, ...restore };
    if (verdict === "accept")
      return {
        card,
        verdict: picked.length && picked.length < all.length ? sides(picked) : "both",
        ...restore,
      };
    return { card, verdict: sides(picked.length ? picked : [side]), superLike: true, ...restore };
  }
  if (card.kind === "set") {
    const likes = (overrides: SetOverrides) => {
      for (const index of liked) overrides[card.items[index].id] = "like";
      return Object.keys(overrides).length ? { overrides } : {};
    };
    if (verdict === "pass") return { card, verdict: "discard", ...likes({}), ...restore };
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
      ...likes(overrides),
      ...restore,
    };
  }
  if (verdict === "pass") return { card, verdict: "discard", passReason, ...restore };
  if (verdict === "accept") return { card, verdict: "keep", ...restore };
  return { card, verdict: "like", ...(card.kind === "dream" && { superLike: true }), ...restore };
}
