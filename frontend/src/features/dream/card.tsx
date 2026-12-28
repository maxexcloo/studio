import type { DreamCard, StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { dateTime, duration, strengthFirst } from "../../lib/format";
import { mediaOf } from "../../queries/dream";
import { mediaLoraNames } from "../viewer/facts";
import { mediaCaption, ownLabel, plainPrompt, sideLabel, titleOf } from "./caption";

const SOURCES: Record<string, string> = {
  animate: "Animates an image",
  change: "Changes a liked image",
  comparison: "Comparison",
  explore: "New ground",
  extend: "Continues a clip",
  love: "From a Like",
  project: "Project",
  remaster: "Remasters a liked clip",
  revisit: "Revisits a liked image",
  series: "Series from a liked image",
  steer: "Steered by you",
  taste: "Familiar ground",
};
export const sourceLabel = (card: DreamCard) => SOURCES[card.source] ?? "Dream";
/** Names a model: `useModelName()`. */
type Named = (id: string) => string;
/** Resolves a model's display name from the live catalogue, job metadata, or media record. */
const resolvedModelName = (modelName: Named, id?: string, jobName?: string, mediaName?: string) =>
  (id && modelName(id)) || jobName || (id && named(id, mediaName)) || "";

/** The model behind `media`, or the card's first. */
export const modelOf = (card: DreamCard, modelName: Named, media?: number) => {
  const job = card.jobs?.find((j) => j.media?.some((m) => m.id === media)) ?? card.jobs?.[0];
  const item = job?.media?.find((m) => m.id === media) ?? job?.media?.[0];
  return resolvedModelName(modelName, job?.model ?? item?.model, job?.modelName, item?.modelName);
};
type Inputs = { sides?: { label?: string; model?: string }[] } | null;
/** A LoRA's Library name by its ID: `useLoraTitles()`. */
type Titled = (id: string) => string | undefined;
/**
 * What sets one result of a card with several apart: its job's label, as Dream named its side, with
 * each LoRA by its Library name, or on a comparison of models the model's name.
 */
export const sideOf = (card: DreamCard, media: StoreMedia, modelName: Named, loraTitle: Titled) => {
  const side = (card.jobs ?? []).findIndex((j) => j.media?.some((m) => m.id === media.id));
  const job = card.jobs?.[side];
  const model = resolvedModelName(
    modelName,
    job?.model ?? media.model,
    job?.modelName,
    media.modelName,
  );
  if (job && card.axis === "model") return model;
  const sides = (card.inputs as Inputs)?.sides;
  const label = ownLabel(job?.label || sides?.[side]?.label, sides);
  if (!label) return job && model;
  const name = (id: string) =>
    loraTitle(id) ?? mediaOf(card).find((m) => m.loraNames?.[id])?.loraNames?.[id] ?? id;
  return sideLabel(card.axis, label, name);
};
/**
 * The rest of what matters about a comparison's side, beyond what its label says sets it apart: its
 * model, the LoRAs it loads that the label doesn't name, with their strengths, and on a comparison of
 * wording how its prompt opens.
 */
export const sideDetail = (
  card: DreamCard,
  media: StoreMedia,
  label: string,
  modelName: Named,
  loraTitle: Titled,
) => {
  const job = card.jobs?.find((j) => j.media?.some((m) => m.id === media.id));
  const model = resolvedModelName(
    modelName,
    media.model || job?.model,
    job?.modelName,
    media.modelName,
  );
  const loras = (media.settings.loras ?? [])
    .map((l) => ({ ...l, title: loraTitle(l.name) ?? media.loraNames?.[l.name] ?? l.name }))
    .filter((l) => !label.includes(l.title))
    .map((l) => strengthFirst(l.title, l.strength));
  const opening = plainPrompt(media.prompt).split(/\s+/).slice(0, 8).join(" ");
  return [card.axis !== "model" && model, ...loras, card.axis === "wording" && `${opening}…`]
    .filter(Boolean)
    .join(" · ");
};
/** The settings a comparison varies, as its card names them. */
const AXES: Record<string, string> = {
  cfg: "Guidance",
  lora: "LoRA",
  model: "Model",
  strength: "Strength",
  wording: "Wording",
};
export const axisOf = (card: DreamCard) => card.axis && (AXES[card.axis] ?? card.axis);
/**
 * What a card shows, in a few words: its result's title (as Dream's writer or its source titled it,
 * else as the gallery described it), the writer's title while nothing is made, else its prompt's first words.
 */
export const titleOfCard = (card: DreamCard, media?: StoreMedia) =>
  media?.title ||
  mediaOf(card).find((m) => m.title)?.title ||
  (card.inputs as { title?: string } | null)?.title ||
  titleOf(card.prompt);
/** A card's heading: the side a comparison shows, else its title. */
export const headingOf = (
  card: DreamCard,
  modelName: Named,
  loraTitle: Titled,
  media?: StoreMedia,
) => (card.axis && media && sideOf(card, media, modelName, loraTitle)) || titleOfCard(card, media);
/**
 * The line under a card's title: a comparison side's model and LoRAs, a set's place and what sets
 * the result apart, or the card's model, active LoRAs, clip length and time.
 */
export const captionOf = (
  card: DreamCard,
  modelName: Named,
  loraTitle: Titled,
  media?: StoreMedia,
  several = false,
) => {
  if (card.axis) {
    const shown = media ?? mediaOf(card)[0];
    if (!shown) return "";
    const heading = sideOf(card, shown, modelName, loraTitle) || "";
    return sideDetail(card, shown, heading, modelName, loraTitle);
  }
  if (!several || !media) {
    const shown = media ?? mediaOf(card)[0];
    return mediaCaption(shown, modelOf(card, modelName, shown?.id), loraTitle, card.createdAt);
  }
  const all = mediaOf(card);
  const place = `${all.findIndex((m) => m.id === media.id) + 1} of ${all.length}`;
  const side = sideOf(card, media, modelName, loraTitle);
  const loras = mediaLoraNames(media, loraTitle).filter(
    (entry) => !side?.includes(entry.replace(/^-?[\d.]+ /, "")),
  );
  const time = media.createdAt || card.createdAt;
  return [
    place,
    side,
    ...loras,
    media.duration ? duration(media.duration) : "",
    time > 0 ? dateTime(time) : "",
  ]
    .filter(Boolean)
    .join(" · ");
};
