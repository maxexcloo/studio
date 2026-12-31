import type { DreamCard, StoreMedia } from "../../../api/types.gen";
import { ROLES } from "../../../app/openers/characters";
import { named } from "../../../data/models/models";
import { dateTime, duration, strengthFirst } from "../../../lib/values/format";
import { lorasBeside, mediaLoraNames } from "../../items/facts/facts";
import { firstSentence, mediaCaption, ownLabel, sideLabel, titleOf } from "../deck/caption";
import type { Picture } from "../deck/deck";
import { mediaOf } from "../queries/deck";

const SOURCES: Record<string, string> = {
  animate: "Animates an image",
  change: "Changes a liked image",
  character: "Someone new",
  comparison: "Comparison",
  explore: "New ground",
  extend: "Continues a clip",
  love: "From a Like",
  project: "Project",
  remaster: "Remasters a liked clip",
  revisit: "Revisits a liked image",
  saved: "From what you saved",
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
/** Whether a card deals several clips, each of which its header tells apart and says why. */
const severalClips = (card: DreamCard) => {
  const all = card.character ? [] : mediaOf(card);
  return all.length > 1 && all.every((m) => m.kind === "video");
};
/** A character card's pictures, in the order it shows them. */
export const picturesOf = (card: DreamCard): Picture[] =>
  ROLES.flatMap(({ role, label }) => {
    const media = mediaOf(card).find((m) => m.id === card.character?.[role]);
    const whole = ["body", "expressions", "turnaround"].includes(role);
    return media ? [{ label, media, whole }] : [];
  });
/** Every item a card holds, once each and in its order, which a viewer over it pages through. */
export const idsOf = (card: DreamCard) => {
  const items = card.character ? picturesOf(card).map((p) => p.media) : mediaOf(card);
  return [...new Set(items.map((m) => m.id))];
};
/** Whether a card's results are told apart by labels: a comparison's sides, or several clips. */
export const hasSides = (card: DreamCard) =>
  !card.character && mediaOf(card).length > 1 && (!!card.axis || severalClips(card));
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
 * What a card calls each of its results, in order, no two the same. Clips older cards left without a
 * label of their own, which read alike, are numbered takes.
 */
export const sideLabels = (card: DreamCard, modelName: Named, loraTitle: Titled) => {
  const own = mediaOf(card).map((m) => sideOf(card, m, modelName, loraTitle));
  return own.map((label, i) => {
    const alike = own.indexOf(label) !== own.lastIndexOf(label);
    if (!label || (alike && !card.axis)) return `${card.axis ? "Side" : "Take"} ${i + 1}`;
    return own.indexOf(label) === i ? label : `${label} (${i + 1})`;
  });
};
/** What a card calls one of its results. */
export const sideLabelOf = (
  card: DreamCard,
  media: StoreMedia,
  modelName: Named,
  loraTitle: Titled,
) =>
  sideLabels(card, modelName, loraTitle)[mediaOf(card).findIndex((m) => m.id === media.id)] ?? "";
/**
 * The rest of what matters about a side, beyond what its label says sets it apart: its model, a
 * clip's length, and on a comparison of wording how its prompt opens.
 */
const sideRest = (card: DreamCard, media: StoreMedia, label: string, modelName: Named) => {
  const job = card.jobs?.find((j) => j.media?.some((m) => m.id === media.id));
  const model = resolvedModelName(
    modelName,
    media.model || job?.model,
    job?.modelName,
    media.modelName,
  );
  const opening = firstSentence(media).split(/\s+/).slice(0, 8).join(" ");
  return [
    model !== label && model,
    // A longer take's label says its length.
    media.duration && !/ · \d+s$/.test(label) ? duration(media.duration) : "",
    card.axis === "wording" && `${opening}…`,
  ]
    .filter(Boolean)
    .join(" · ");
};
/** The LoRAs a result loads that its side's label doesn't name, strength first. */
const sideLoras = (media: StoreMedia, label: string, loraTitle: Titled) =>
  (media.settings.loras ?? [])
    .map((l) => ({ ...l, title: loraTitle(l.name) ?? media.loraNames?.[l.name] ?? l.name }))
    .filter((l) => !label.includes(l.title))
    .map((l) => strengthFirst(l.title, l.strength))
    .join(" · ");
/** What else a side was made with, on one line. */
export const sideDetail = (
  card: DreamCard,
  media: StoreMedia,
  label: string,
  modelName: Named,
  loraTitle: Titled,
) =>
  [sideRest(card, media, label, modelName), sideLoras(media, label, loraTitle)]
    .filter(Boolean)
    .join(" · ");
/** The settings a comparison varies, as its card names them. */
const AXES: Record<string, string> = {
  cfg: "Guidance",
  lora: "LoRA",
  model: "Model",
  strength: "Strength",
  wording: "Wording",
};
export const axisOf = (card: DreamCard) =>
  card.axis ? (AXES[card.axis] ?? card.axis) : severalClips(card) ? "Take" : undefined;
/**
 * What a card shows, in a few words: its result's title (as Dream's writer or its source titled it,
 * else as the gallery described it), the writer's title while nothing is made, else its prompt's first words.
 */
export const titleOfCard = (card: DreamCard, media?: StoreMedia) =>
  media?.title ||
  mediaOf(card).find((m) => m.title)?.title ||
  (card.inputs as { title?: string } | null)?.title ||
  titleOf(card);
/** A card's heading: the side a comparison or a card of several clips shows, else its title. */
export const headingOf = (
  card: DreamCard,
  modelName: Named,
  loraTitle: Titled,
  media?: StoreMedia,
) =>
  (media && hasSides(card) && sideLabelOf(card, media, modelName, loraTitle)) ||
  titleOfCard(card, media);
/**
 * The line under a card's title: why a card of several clips was made, a comparison side's model, a
 * set's place and what sets the result apart, or the card's model, clip length and time.
 */
export const captionOf = (
  card: DreamCard,
  modelName: Named,
  loraTitle: Titled,
  media?: StoreMedia,
  several = false,
) => {
  if (severalClips(card) && card.reason) return card.reason;
  if (hasSides(card) || card.axis) {
    const shown = media ?? mediaOf(card)[0];
    return shown
      ? sideRest(card, shown, sideLabelOf(card, shown, modelName, loraTitle), modelName)
      : "";
  }
  if (!several || !media) {
    const shown = media ?? mediaOf(card)[0];
    return mediaCaption(shown, modelOf(card, modelName, shown?.id), card.createdAt);
  }
  const all = mediaOf(card);
  const place = `${all.findIndex((m) => m.id === media.id) + 1} of ${all.length}`;
  const side = sideOf(card, media, modelName, loraTitle);
  const time = media.createdAt || card.createdAt;
  return [
    place,
    side,
    media.duration ? duration(media.duration) : "",
    time > 0 ? dateTime(time) : "",
  ]
    .filter(Boolean)
    .join(" · ");
};
/**
 * The line under a card's caption: its LoRAs, but those a side's heading or place names. A clip whose
 * caption says why it was made has its model and length here too.
 */
export const lorasOf = (
  card: DreamCard,
  modelName: Named,
  loraTitle: Titled,
  media?: StoreMedia,
  several = false,
) => {
  const shown = media ?? mediaOf(card)[0];
  if (!shown) return "";
  if (hasSides(card) || card.axis) {
    const label = sideLabelOf(card, shown, modelName, loraTitle);
    return severalClips(card) && card.reason
      ? sideDetail(card, shown, label, modelName, loraTitle)
      : sideLoras(shown, label, loraTitle);
  }
  const side = (several && sideOf(card, shown, modelName, loraTitle)) || "";
  return lorasBeside(side, mediaLoraNames(shown, loraTitle)).join(" · ");
};
