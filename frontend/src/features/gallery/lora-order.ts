// The one list of LoRAs the item menus offer: which, in what order and how each runs.
import type { StoreLoRA } from "../../api/types.gen";
import { collate } from "../../lib/sort";
import type { Lora } from "../../queries/library";

type Offered = Pick<
  Lora,
  "hidden" | "name" | "range" | "rating" | "role" | "slider" | "strength" | "unreviewed" | "uses"
>;

/**
 * How a LoRA runs when it is tried: at its default strength, or, for a slider whose record starts it
 * at nothing, at 1 within its range, towards either of its words.
 */
export function tried(l: Pick<Offered, "name" | "range" | "slider" | "strength">) {
  const within = (n: number) => (l.range ? Math.min(Math.max(n, l.range[0]), l.range[1]) : n);
  const strength = l.strength || within(1) || within(-1) || 1;
  const size = Math.abs(strength);
  const words = l.slider
    ? [
        { word: l.slider.positive, strength: within(size) },
        { word: l.slider.negative, strength: within(-size) },
      ]
    : [];
  return {
    run: { name: l.name, strength } satisfies StoreLoRA,
    sides: words
      .filter((s) => s.word && s.strength * (s.word === l.slider?.positive ? 1 : -1) > 0)
      .map((s) => ({ word: s.word, run: { name: l.name, strength: s.strength } })),
  };
}

const liked = (l: Offered) => Number(l.rating === "star") - Number(l.rating === "hide");

/**
 * The LoRAs to offer: liked and most used first, then A–Z, those no administrator has reviewed last
 * of all. Hidden and speed ones, and one for edits outside an edit, are left out.
 */
export const inOrder = <T extends Offered>(
  list: T[],
  titleOf: (name: string) => string,
  editing: boolean,
) =>
  list
    .filter((l) => !l.hidden && l.role !== "speed" && (editing || l.role !== "edit"))
    .sort(
      (a, b) =>
        Number(!!a.unreviewed) - Number(!!b.unreviewed) ||
        liked(b) - liked(a) ||
        b.uses - a.uses ||
        collate(titleOf(a.name), titleOf(b.name)),
    );

/** A stack with a LoRA put on it, or taken off where it is on. */
export const toggledLora = (stack: StoreLoRA[], l: StoreLoRA) =>
  stack.some((x) => x.name === l.name) ? stack.filter((x) => x.name !== l.name) : [...stack, l];
