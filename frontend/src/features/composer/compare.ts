import type { MediaModel } from "../../queries/models";
// The runs a comparison makes beyond the plain axes: LoRA strengths mixed across the stack, and
// why a variant can't run on its model.
import type { Compare, Draft } from "./draft";
import { stateOf } from "./profile";

/** Studio compares at most this many variants at once. */
export const maxVariants = 26;

type Mix = { name: string; strength: number }[];

/** Every combination of the chosen strengths across the enabled LoRAs, a strength of 0 leaving one out. */
export function loraMixes(c: Compare, d: Draft): Mix[] {
  const names = d.loras.filter((l) => l.enabled).map((l) => l.name);
  const strengths = c.values.map(Number);
  const mixes = names.reduce<Mix[]>(
    (all, name) =>
      all.flatMap((mix) =>
        strengths.map((strength) => (strength ? [...mix, { name, strength }] : mix)),
      ),
    [[]],
  );
  const seen = new Set<string>();
  return mixes.filter((mix) => {
    const key = JSON.stringify(mix);
    return !seen.has(key) && !(seen.add(key), false);
  });
}

/** Strengths to compare a LoRA at: five across its suggested range in tenths, else 0.4 to 1. */
export function strengthSweep(range?: number[]) {
  const [low, high] = range ?? [];
  if (low === undefined || high === undefined || high <= low) return ["0.4", "0.6", "0.8", "1"];
  const steps = [0, 1, 2, 3, 4].map((n) =>
    String(Math.round((low + ((high - low) * n) / 4) * 10) / 10),
  );
  return [...new Set(steps)];
}

/** How many runs the comparison makes; none until a LoRA comparison has its LoRA. */
export const variantCount = (c: Compare, d: Draft) =>
  c.axis !== "lora"
    ? c.values.length
    : c.mix
      ? loraMixes(c, d).length
      : c.lora
        ? c.values.length
        : 0;

/** Why the comparison can't run, or nothing. */
export function compareProblem(c: Compare, d: Draft, p: MediaModel, all: MediaModel[]) {
  const n = variantCount(c, d);
  if (c.axis === "lora" && !c.mix && !c.lora) return "Choose a LoRA to compare.";
  if (n < 2) return "Add at least two values to compare.";
  if (n > maxVariants) return `Choose at most ${maxVariants} variants to compare.`;
  const models = c.axis === "model" ? all.filter((m) => c.values.includes(m.id)) : [p];
  for (const m of models) {
    const blocked = stateOf(m.state).blocked;
    if (blocked) return `${m.name} ${blocked}`;
  }
}
