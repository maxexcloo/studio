// What Studio's Dream cards say about themselves: their media, names, sources and inputs.
import type { DreamCard, JSONValue } from "studio-web/types";

import type { DeckCard } from "./deck.ts";

export type { DreamCard };
export type DreamKind = "image" | "video";

/** Why a pass passed; a plain Pass is "skip". Not My Taste and a plain Pass dislike the result. */
export type PassReason = "glitch" | "similar" | "skip" | "taste";
export const passReasonLabels = {
  taste: "Not My Taste",
  similar: "Too Similar",
  glitch: "Glitch",
} satisfies Record<Exclude<PassReason, "skip">, string>;
export const passReasons = Object.keys(passReasonLabels) as (keyof typeof passReasonLabels)[];

/** The card's media, in order; a set or comparison has several. */
export const mediaOf = (card: DreamCard) => (card.jobs ?? []).flatMap((job) => job.mediaIds ?? []);

/** The card's title: its set's name, else the prompt's first phrase. */
export const cardTitle = (card: DreamCard) =>
  inputsOf(card).series || card.prompt.split(/[.,\n]/, 1)[0]?.trim() || "Untitled Dream";

/** A comparison or a set: a card with several results to pick between. */
export const isMulti = (card: DeckCard) => card.kind === "pair" || card.kind === "set";

/** A comparison's sides go by letter, a set's members by number. */
export const memberName = (format: string, index: number) =>
  format === "pair" ? String.fromCharCode(65 + index) : String(index + 1);

/** Where a card's idea came from, as its caption and Details name it. */
export const sourceLabels: Record<string, string> = {
  animate: "Animates an image",
  comparison: "Comparison",
  explore: "New ground",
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
  sides?: { label: string; model?: string }[];
  sourceMedia?: number;
  steeredBy?: number;
  styles?: string;
};

export const inputsOf = (card: DreamCard): CardInputs =>
  card.inputs && typeof card.inputs === "object" && !Array.isArray(card.inputs)
    ? (card.inputs as CardInputs)
    : {};

/** A member's recorded choice: keep (Accepted), like (Liked) or pass (Passed). */
export const choiceOf = (card: DreamCard, media: number) =>
  card.choices?.find((each) => each.mediaId === media);

export const choiceLabels: Record<string, string> = {
  keep: "Accepted",
  like: "Liked",
  pass: "Passed",
};
