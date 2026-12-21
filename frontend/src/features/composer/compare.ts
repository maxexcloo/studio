import type { MediaModel } from "../../queries/models";
// The runs a comparison makes beyond the plain axes: LoRA strengths mixed across the stack, and
// why a variant can't run on its model.
import type { Compare, Draft } from "./draft";
import { clipSlots, slots, stateOf } from "./profile";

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

/** How many runs the comparison makes. */
export const variantCount = (c: Compare, d: Draft) =>
  c.axis === "lora" && c.mix ? loraMixes(c, d).length : c.values.length;

/** Why the comparison can't run, or nothing. */
export function compareProblem(c: Compare, d: Draft, p: MediaModel, all: MediaModel[]) {
  const n = variantCount(c, d);
  if (n < 2) return "Add at least two values to compare.";
  if (n > maxVariants) return `Choose at most ${maxVariants} variants to compare.`;
  const models = c.axis === "model" ? all.filter((m) => c.values.includes(m.id)) : [p];
  for (const m of models) {
    const blocked = stateOf(m.state).blocked;
    if (blocked) return `${m.name} ${blocked}`;
    if (m.cloud && d.loras.some((l) => l.enabled)) return `${m.name} takes no LoRAs.`;
    if (
      d.references.length > slots(m.caps, d.videoMode).length ||
      d.pictures.length > clipSlots(m.caps, d.videoMode).pictures.length
    )
      return `${m.name} can't use every reference.`;
  }
}
