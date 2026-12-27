import type { StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { dateTime, duration } from "../../lib/format";

/** H3's description section, which holds what the clip shows; its other sections are sound. */
const DESCRIPTION = /integrated_multimodal_description:\s*([\s\S]*?)(?:\n\s*\n|\n[a-z_]+:|$)/;

/**
 * A prompt as one plain line for a card: the descriptive part's first sentence without the
 * structure models read, such as H3's section labels, [Shot N] and cut times, <d> lines and speaker
 * tags. The whole prompt stays in Details.
 */
export function plainPrompt(prompt: string): string {
  const text = (DESCRIPTION.exec(prompt)?.[1] ?? prompt)
    .replace(/^[a-z]+(?:_[a-z]+)+:\s*/gm, "")
    .replace(/<d>\s*(?:\[[^\]]*\]\s*)?([^<]*)<\/d>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\bAt \d+:\d+(?:\.\d+)?,\s*/g, "")
    .replace(/\(S\d+(?:,\s*S\d+)*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
}

/** A card's short title: its plain prompt up to the first comma, colon or full stop. */
export const titleOf = (prompt: string) =>
  plainPrompt(prompt)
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

/** The Library names (with strength) of any LoRAs `media` used, skipping unnamed raw IDs. */
export const mediaLoraNames = (
  media?: StoreMedia,
  loraTitle?: (id: string) => string | undefined,
) =>
  (media?.settings?.loras ?? [])
    .map((l) => {
      const name = named(l.name, loraTitle?.(l.name), media?.loraNames?.[l.name]);
      if (!name) return "";
      const w = l.strength != null ? Number(Number(l.strength).toFixed(2)) : undefined;
      return w !== undefined && !Number.isNaN(w) ? `${name} (${w})` : name;
    })
    .filter(Boolean);

/** Consistent metadata line for a deck card: model, LoRAs, clip length, and when it was made. */
export const mediaCaption = (
  media: StoreMedia | undefined,
  model: string | undefined,
  loraTitle?: (id: string) => string | undefined,
  createdAt?: number,
) => {
  const time = media?.createdAt || createdAt || 0;
  return [
    model,
    ...mediaLoraNames(media, loraTitle),
    media?.duration ? duration(media.duration) : "",
    time > 0 ? dateTime(time) : "",
  ]
    .filter(Boolean)
    .join(" · ");
};
