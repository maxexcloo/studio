// What Studio's Dream cards say about themselves: their media, names, sources and inputs.
import type { DreamCard, JSONValue } from "studio-web/types";

import type { DeckCard } from "./deck.ts";

export type { DreamCard };
export type DreamKind = "image" | "video";

/**
 * Why a Dream result was disliked; a plain Dislike is "skip". Not My Taste and a plain Dislike
 * dislike the result; Too Similar and Glitch only discard it.
 */
export type DislikeReason = "glitch" | "similar" | "skip" | "taste";
export const dislikeReasonLabels = {
  taste: "Not My Taste",
  similar: "Too Similar",
  glitch: "Glitch",
} satisfies Record<Exclude<DislikeReason, "skip">, string>;
export const dislikeReasons = Object.keys(
  dislikeReasonLabels,
) as (keyof typeof dislikeReasonLabels)[];

/** The card's media, in order; a set has several. */
export const mediaOf = (card: DreamCard) =>
  (card.jobs ?? []).flatMap((job) => (job.media ?? []).map((m) => m.id));

/** The card's title: its set's name, else the prompt's first phrase. */
export const cardTitle = (card: DreamCard) =>
  inputsOf(card).series || card.prompt.split(/[.,\n]/, 1)[0]?.trim() || "Untitled Dream";

/** A set: a card with several results to pick between. */
export const isMulti = (card: DeckCard) => card.kind === "set";

/** A set's members go by number. */
export const memberName = (index: number) => String(index + 1);

/** Where a card's idea came from, as its caption and Details name it. */
export const sourceLabels: Record<string, string> = {
  animate: "Animates an image",
  comparison: "Comparison",
  explore: "New ground",
  extend: "Continues a kept clip",
  love: "From a Like",
  project: "Project",
  remaster: "Remasters a kept clip",
  revisit: "Revisits a liked image",
  series: "Series from a liked image",
  steer: "More like this",
  taste: "Familiar ground",
};

/** What a card was made from, as Dream recorded it (internal/plugins/dream/ideas.go). */
export type CardInputs = {
  idea?: string;
  likes?: string[];
  model?: string;
  params?: Record<string, JSONValue>;
  person?: string;
  project?: string;
  prompts?: string[];
  referenceIds?: number[];
  series?: string;
  sourceMedia?: number;
  steeredBy?: number;
  styles?: string;
};

export const inputsOf = (card: DreamCard): CardInputs =>
  card.inputs && typeof card.inputs === "object" && !Array.isArray(card.inputs)
    ? (card.inputs as CardInputs)
    : {};

/** A member's recorded choice: keep (Kept), like (Liked) or pass (Discarded). */
export const choiceOf = (card: DreamCard, media: number) =>
  card.choices?.find((each) => each.mediaId === media);

export const choiceLabels: Record<string, string> = {
  keep: "Kept",
  like: "Liked",
  pass: "Discarded",
};
