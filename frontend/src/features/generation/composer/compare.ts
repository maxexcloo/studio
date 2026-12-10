import type { Profile } from "studio-web";
// A comparison from the composer: the draft run as variants that differ along one axis, queued
// together by the Compare plugin (`POST /api/plugins/compare/comparisons`). Variants share one
// seed unless the seed is what changes, so only the axis differs.
import type { JSONValue, StudioRequest } from "studio-web/types";

import type { CompareSetup, Draft, Lora } from "./draft";
import { fitsFamily, maxLoras, strengthOf } from "./loraActions";
import type { LoraInfo } from "./loraData";
import { jobBody } from "./request";
import { fits } from "./size";

export type ComparisonBody = StudioRequest<"POST /api/plugins/compare/comparisons">;
type Variant = NonNullable<ComparisonBody["variants"]>[number];

export const maxVariants = 26;

export const compareAxes: { label: string; value: CompareSetup["axis"] }[] = [
  { label: "LoRA", value: "lora" },
  { label: "Model", value: "model" },
  { label: "Prompt", value: "prompt" },
  { label: "Resolution", value: "size" },
  { label: "Seed", value: "seed" },
];

/** A cloud model takes no LoRAs, so a comparison on one varies anything else. */
export const axesFor = (profile: Profile) =>
  profile.cloud ? compareAxes.filter(({ value }) => value !== "lora") : compareAxes;

/**
 * Strengths to compare a LoRA at: its range's ends, its default and round steps between (0 to 2
 * without a range), never 0, since leaving the LoRA out is its own choice.
 */
export function strengthChoices(info: LoraInfo | undefined) {
  const { max, min, start } = strengthOf(info);
  const step =
    [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10].find((each) => (max - min) / each <= 8) ?? 10;
  const values = new Set([min, max, start]);
  for (let index = Math.ceil(min / step - 1e-9); index * step <= max + 1e-9; index++)
    values.add(Math.round(index * step * 100) / 100);
  values.delete(0);
  return [...values].filter((value) => value >= min && value <= max).sort((a, b) => a - b);
}

export const newComparison = (axis: CompareSetup["axis"]): CompareSetup => ({
  axis,
  loras: [],
  mix: false,
  models: [],
  seeds: 4,
  sizes: [],
  without: true,
});

/** Each line of the prompt is one variant on the Prompt axis. */
export const promptLines = (prompt: string) =>
  prompt
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

/** Every mix of the chosen strengths, one LoRA's strength (or none) at a time. */
function loraMixes(setup: CompareSetup) {
  type Mix = { name: string; strength: number }[];
  const choices = setup.loras.filter((lora) => lora.strengths.length);
  if (!setup.mix || choices.length < 2)
    return [
      ...(setup.without ? [[] as Mix] : []),
      ...choices.flatMap((lora) =>
        lora.strengths.map((strength) => [{ name: lora.name, strength }]),
      ),
    ];
  let mixes: Mix[] = [[]];
  for (const lora of choices)
    mixes = mixes.flatMap((mix) => [
      mix,
      ...lora.strengths.map((strength) => [...mix, { name: lora.name, strength }]),
    ]);
  return setup.without ? mixes : mixes.filter((mix) => mix.length);
}

/**
 * The draft moved to another model for a Model comparison: the LoRAs of that model's family, and
 * the model's own steps and guidance, which were set for the draft's model.
 */
function onModel(draft: Draft, other: Profile, catalogue: Map<string, LoraInfo>): Draft {
  const {
    guidance_scale: _guidance,
    num_inference_steps: _steps,
    size,
    ...settings
  } = draft.settings;
  const family = other.loras && !other.cloud ? other.family : undefined;
  const fitting = (lora: Lora) =>
    Boolean(family && fitsFamily(catalogue.get(lora.name)?.family, family));
  return {
    ...draft,
    loras: draft.loras.filter(fitting),
    settings: { ...settings, ...(size && fits(size, other.maxPixels) && { size }) },
  };
}

/** The variants a comparison set up on the draft runs; `catalogue` holds each LoRA's entry. */
export function comparisonVariants(
  draft: Draft,
  profile: Profile,
  profiles: Profile[],
  catalogue: Map<string, LoraInfo>,
): Variant[] {
  const setup = draft.compare;
  if (!setup) return [];
  const base = jobBody({ ...draft, settings: { ...draft.settings, n: 1 } }, profile);
  const settings = (changes: Record<string, JSONValue> = {}) => {
    const { prompt: _prompt, ...rest } = (base.request ?? {}) as Record<string, JSONValue>;
    return { ...rest, ...changes };
  };
  const variant = (label: string, changes?: Record<string, JSONValue>): Variant => ({
    kind: base.kind,
    label,
    model: base.model,
    provider: base.provider,
    settings: settings(changes),
  });
  switch (setup.axis) {
    case "model":
      return [profile.id, ...setup.models.filter((id) => id !== profile.id)].flatMap((id) => {
        const other = profiles.find((each) => each.id === id);
        if (!other) return [];
        const moved = id === profile.id ? draft : onModel(draft, other, catalogue);
        const body = jobBody({ ...moved, settings: { ...moved.settings, n: 1 } }, other);
        const { prompt: _prompt, ...rest } = (body.request ?? {}) as Record<string, JSONValue>;
        return [
          {
            kind: body.kind,
            label: other.name,
            model: other.id,
            provider: body.provider,
            settings: rest,
          },
        ];
      });
    case "prompt":
      return promptLines(draft.prompt).map((line, index) =>
        variant(`Prompt ${index + 1}`, { prompt: line }),
      );
    case "seed": {
      const first = draft.settings.seed ?? randomSeed();
      return Array.from({ length: setup.seeds }, (_, index) => {
        const seed = index ? randomSeed() : first;
        return variant(`Seed ${seed}`, { seed });
      });
    }
    case "size":
      // Sizes picked for a larger model drop out when the draft moves to a smaller one.
      return setup.sizes
        .filter((size) => fits(size, profile.maxPixels))
        .map((size) => variant(size.replace("x", " × "), { size }));
    case "lora": {
      const others = draft.loras.filter(
        (lora) => lora.enabled && !setup.loras.some((each) => each.name === lora.name),
      );
      return loraMixes(setup).map((mix) =>
        variant(
          mix.length ? mix.map((lora) => `${lora.name} ${lora.strength}`).join(" + ") : "Without",
          {
            loras: [
              ...others.map((lora) => `${lora.name}:${lora.strength}`),
              ...mix.map((lora) => `${lora.name}:${lora.strength}`),
            ],
          },
        ),
      );
    }
  }
}

/** Why a variant can't run on its model, as the composer would refuse that run alone. */
function variantProblem(variant: Variant, draft: Draft, profiles: Profile[]) {
  const profile = profiles.find((each) => each.id === variant.model);
  const settings = variant.settings ?? {};
  const loras = Array.isArray(settings.loras) ? settings.loras.length : 0;
  const references = Array.isArray(settings.referenceIds) ? settings.referenceIds.length : 0;
  if (!profile || profile.status === "Failed") return "This model isn't ready.";
  if (loras && profile.cloud) return "This model takes no LoRAs.";
  if (loras > maxLoras) return `This model takes at most ${maxLoras} enabled LoRAs.`;
  if (references < draft.references.length) return "This model can't use every reference.";
}

/** The comparison request, or why it can't run yet. */
export function comparisonRun(
  draft: Draft,
  profile: Profile,
  profiles: Profile[],
  catalogue: Map<string, LoraInfo>,
): { body?: ComparisonBody; blockedReason?: string; count: number } {
  const variants = comparisonVariants(draft, profile, profiles, catalogue);
  const count = variants.length;
  if (count < 2 || count > maxVariants)
    return { blockedReason: `Choose 2–${maxVariants} variants to compare.`, count };
  for (const variant of variants) {
    const problem = variantProblem(variant, draft, profiles);
    if (problem) return { blockedReason: `${variant.label}: ${problem}`, count };
  }
  const keys = variants.map((each) => JSON.stringify([each.model, each.settings]));
  if (new Set(keys).size < keys.length)
    return { blockedReason: "Change a variant so each one differs.", count };
  // Variants share one seed unless the seed is what changes.
  const seed = draft.settings.seed ?? randomSeed();
  const shared = variants.map((each) =>
    draft.compare?.axis === "seed" || !each.settings
      ? each
      : { ...each, settings: { seed, ...each.settings } },
  );
  const prompt =
    draft.compare?.axis === "prompt" ? (promptLines(draft.prompt)[0] ?? "") : draft.prompt;
  return { body: { prompt, title: prompt.slice(0, 200), variants: shared }, count };
}
