// The runs a comparison makes beyond the plain axes: LoRAs alone or mixed at their strengths, and
// why a variant can't run on its model.
import type { MediaModel } from "../../../queries/models/models";
import { stateOf } from "../../models/profile";
import type { Compare } from "../draft/draft";

type Mix = { name: string; strength: number }[];

/** Every combination of the compared LoRAs' strengths. */
export const loraMixes = (c: Compare) =>
  (c.loras ?? []).reduce<Mix[]>(
    (all, l) =>
      all.flatMap((mix) => l.values.map((v) => [...mix, { name: l.name, strength: Number(v) }])),
    [[]],
  );

/** The compared LoRAs in each run: each alone at its strengths, or mixed, then none of them for Without. */
export function loraVariants(c: Compare): Mix[] {
  const loras = c.loras ?? [];
  if (!loras.length) return [];
  const runs = c.mix
    ? loraMixes(c)
    : loras.flatMap((l) => l.values.map((v) => [{ name: l.name, strength: Number(v) }]));
  return c.without ? [...runs, []] : runs;
}

/** The furthest from 0 Studio applies a LoRA, though a slider's suggested range may pass it. */
const MOST = 16;

/** Strengths to compare a LoRA at: five across its suggested range in tenths, else 0.4 to 1. */
export function strengthSweep(range?: number[]) {
  const [low, high] = (range ?? []).map((n) => Math.min(Math.max(n, -MOST), MOST));
  if (low === undefined || high === undefined || high <= low) return ["0.4", "0.6", "0.8", "1"];
  const steps = [0, 1, 2, 3, 4].map((n) =>
    String(Math.round((low + ((high - low) * n) / 4) * 10) / 10),
  );
  return [...new Set(steps)];
}

/** How many runs the comparison makes; none until a LoRA comparison has its LoRA. */
export const variantCount = (c: Compare) =>
  c.axis === "lora"
    ? loraVariants(c).length
    : c.axis === "matrix"
      ? (c.values.length || 1) * (c.models?.length ?? 0) * (c.count ?? 1)
      : c.values.length;

/** Why the comparison can't run, or nothing. */
export function compareProblem(c: Compare, p: MediaModel, all: MediaModel[]) {
  const n = variantCount(c);
  if (c.axis === "lora" && !c.loras?.length) return "Choose a LoRA to compare.";
  if (c.axis === "matrix" && !c.models?.length) return "Choose the models to compare.";
  if (n < 2) return "Add at least two values to compare.";
  const ids = c.axis === "model" ? c.values : c.axis === "matrix" ? c.models : undefined;
  const models = ids ? all.filter((m) => ids.includes(m.id)) : [p];
  for (const m of models) {
    const blocked = stateOf(m.state).blocked;
    if (blocked) return `${m.name} ${blocked}`;
  }
}
