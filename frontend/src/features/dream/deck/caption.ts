import type { StoreMedia } from "../../../api/types.gen";
import { dateTime, duration } from "../../../lib/values/format";

/** Words a prompt was written in, with their plain form where Studio serves one. */
type Worded = { prompt: string; plain?: string };

/** A prompt's first sentence on one line, for a card. The whole prompt stays in Details. */
export function firstSentence({ prompt, plain }: Worded): string {
  const text = (plain || prompt).replace(/\s+/g, " ").trim();
  return /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
}

/** A card's short title: its prompt up to the first comma, colon or full stop. */
export const titleOf = (from: Worded) =>
  firstSentence(from)
    .split(/[,;:]|\.(?=\s|$)/)[0]!
    .trim();

/**
 * A comparison side's label as Dream wrote it, with each LoRA named by `name`: a LoRA's sides read
 * "With lora-id", "Without lora-id" or "lora-id + lora-id", and a strength's "lora-id 0.4", whose
 * strength leads so a long name can't cut it off.
 */
export function sideLabel(axis: string | undefined, label: string, name: (id: string) => string) {
  if (axis === "strength")
    return label.replace(/^(.+) (\S+)$/, (_, id: string, w: string) => `${w} · ${name(id)}`);
  if (axis !== "lora") return label;
  const [, lead, id] = /^(With|Without) (.+)$/.exec(label) ?? [];
  return id ? `${lead} ${name(id)}` : label.split(" + ").map(name).join(" + ");
}

/** A side's label unless it is only a model's ID, as older cards label theirs. */
export const ownLabel = (label?: string, sides?: { model?: string }[]) =>
  sides?.some((s) => s.model === label) ? undefined : label;

/** Consistent metadata line for a deck card: model, clip length, and when it was made. */
export const mediaCaption = (
  media: StoreMedia | undefined,
  model: string | undefined,
  createdAt?: number,
) => {
  const time = media?.createdAt || createdAt || 0;
  return [model, media?.duration ? duration(media.duration) : "", time > 0 ? dateTime(time) : ""]
    .filter(Boolean)
    .join(" · ");
};
