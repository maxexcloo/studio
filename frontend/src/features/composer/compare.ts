import type { MediaModel } from "../../queries/models";
// The runs a comparison makes beyond the plain axes: several LoRAs each at its own strengths, and
// why a variant can't run on its model.
import type { Compare } from "./draft";
import { stateOf } from "./profile";

/** Studio compares at most this many variants at once. */
export const maxVariants = 26;

type Mix = { name: string; strength: number; triggers?: string[] }[];

const compared = (c: Compare) => (c.loras ?? []).filter((l) => l.strengths.length);
const mixing = (c: Compare) => !!c.mix && compared(c).length > 1;

/**
 * The LoRAs each run of a LoRA comparison adds: one LoRA at one of its strengths, or with Mix every
 * combination of the LoRAs' strengths, where Without also leaves each out in turn.
 */
export function loraMixes(c: Compare): Mix[] {
  const at = (l: { name: string; triggers?: string[] }, strength: number) => ({
    name: l.name,
    strength,
    triggers: l.triggers,
  });
  if (!mixing(c))
    return [
      ...(c.without ? [[]] : []),
      ...compared(c).flatMap((l) => l.strengths.map((s) => [at(l, s)])),
    ];
  return compared(c).reduce<Mix[]>(
    (all, l) =>
      all.flatMap((mix) => [
        ...(c.without ? [mix] : []),
        ...l.strengths.map((s) => [...mix, at(l, s)]),
      ]),
    [[]],
  );
}

/** Strengths to compare a LoRA at: five across its suggested range in tenths, else 0.4 to 1. */
export function strengthSweep(range?: number[]) {
  const [low, high] = range ?? [];
  if (low === undefined || high === undefined || high <= low) return [0.4, 0.6, 0.8, 1];
  const steps = [0, 1, 2, 3, 4].map((n) => Math.round((low + ((high - low) * n) / 4) * 10) / 10);
  return [...new Set(steps)];
}

/** How many runs the comparison makes, counted without building a mix's every combination. */
export function variantCount(c: Compare) {
  if (c.axis !== "lora") return c.values.length;
  const without = Number(!!c.without);
  return mixing(c)
    ? compared(c).reduce((n, l) => n * (l.strengths.length + without), 1)
    : compared(c).reduce((n, l) => n + l.strengths.length, without);
}

/** Why the comparison can't run, or nothing. */
export function compareProblem(c: Compare, p: MediaModel, all: MediaModel[]) {
  const n = variantCount(c);
  if (c.axis === "lora" && !c.loras?.length) return "Choose a LoRA to compare.";
  if (n < 2) return "Add at least two values to compare.";
  if (n > maxVariants) return `Choose at most ${maxVariants} variants to compare.`;
  const models = c.axis === "model" ? all.filter((m) => c.values.includes(m.id)) : [p];
  for (const m of models) {
    const blocked = stateOf(m.state).blocked;
    if (blocked) return `${m.name} ${blocked}`;
  }
}
