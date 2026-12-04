// Dream's card model and synthetic card maker. Deterministic, made from the sample catalogue.
import { catalogue, type MediaItem } from "@/media/catalogue";

export type Variant = { item: MediaItem; model: string };
export type CardKind = "pair" | "set" | "single";
export type Card = {
  id: string;
  idea: string;
  kind: CardKind;
  /** Why Studio made it, shown on the card. */
  reason: string;
  variants: Variant[];
};
export type Rating = "keep" | "pass";
export type Outcome =
  | { type: "keep" | "neither" | "pass" | "skip" | "tie" }
  | { loved: Variant; type: "love" }
  | { ratings: Record<string, Rating>; type: "rated" }
  | { type: "winner"; winner: Variant };

const MODELS = ["Radiance XL", "Radiance Turbo", "Flux Dev", "Wan Video"];
export const THEMES = [
  "warmer light",
  "cooler palettes",
  "wide landscapes",
  "close textures",
  "night",
];

export const pick = <T>(list: T[], index: number) => list[index % list.length] as T;

/** The nth card Dream makes: mostly singles, every fifth a pair, now and then a set. */
export function makeCard(n: number, idea = ""): Card {
  const kind: CardKind = n % 5 === 2 ? "pair" : n % 7 === 5 ? "set" : "single";
  const count = { pair: 2, set: 4, single: 1 }[kind];
  const variants = Array.from({ length: count }, (_, index) => ({
    item: pick(catalogue, n * 3 + index),
    model: pick(MODELS, n + index),
  }));
  const lead = variants[0]?.item.title ?? "";
  const reason = {
    pair: "Comparing two models on the same idea",
    set: `Trying ${count} takes on ${pick(THEMES, n)}`,
    single: n % 2 ? `Exploring ${pick(THEMES, n)}` : "Close to pieces you kept",
  }[kind];
  return {
    id: `dream-${n}`,
    idea: idea || `${lead}, ${pick(THEMES, n + 1)}`,
    kind,
    reason,
    variants,
  };
}

export const variationsId = (card: Card) => `${card.id}-variations`;

/** A set of variations on the loved variant, which Dream makes next. */
export function variationsOf(card: Card, loved: Variant): Card {
  const base = loved.item;
  const at = catalogue.indexOf(base);
  return {
    id: variationsId(card),
    idea: `Variations of ${base.title}`,
    kind: "set",
    reason: "You loved this, so these come first",
    variants: [0, 1, 2, 3].map((offset) => ({
      item: pick(catalogue, at + offset),
      model: pick(MODELS, offset),
    })),
  };
}

/** What a verdict puts in the Library. */
export function keptItems(card: Card, outcome: Outcome): MediaItem[] {
  switch (outcome.type) {
    case "keep":
    case "tie":
      return card.variants.map((variant) => variant.item);
    case "love":
      return [outcome.loved.item];
    case "rated":
      return card.variants
        .filter((variant) => outcome.ratings[variant.item.id] === "keep")
        .map((variant) => variant.item);
    case "winner":
      return [outcome.winner.item];
    default:
      return [];
  }
}

export function describe(outcome: Outcome) {
  switch (outcome.type) {
    case "keep":
      return "Kept in Gallery";
    case "love":
      return "Loved; variations are next";
    case "neither":
      return "Neither kept";
    case "pass":
      return "Passed";
    case "rated":
      return `Rated ${Object.keys(outcome.ratings).length} of the set`;
    case "skip":
      return "Skipped";
    case "tie":
      return "Kept both as a tie";
    case "winner":
      return `${outcome.winner.model} wins`;
  }
}
