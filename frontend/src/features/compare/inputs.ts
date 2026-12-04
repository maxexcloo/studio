import { compareVariants, letter } from "../../../../shared/compare.ts";
import type { ComposerInput } from "../../../../shared/generation-input";
import { plural } from "../../../../shared/plural.ts";
import { activeLora } from "../../../../shared/profiles.ts";
import type { Resolution } from "../../../../shared/resolution.ts";
import type { Draft, LoraComparison, Variant } from "../generation/GenerationProvider";
import { referenceAsset } from "../generation/payload.ts";

export function loraVariantCount({ loras, mix, without }: LoraComparison) {
  const counts = loras.map(({ strengths }) => strengths.length);
  const count =
    mix && counts.length
      ? counts.reduce((n, each) => n * each, 1)
      : counts.reduce((n, each) => n + each, 0);
  return count + Number(without);
}

/** One adapter at a time or every strength combination, on the untouched active stack. */
export function loraInputs(input: ComposerInput, compare: LoraComparison) {
  const count = loraVariantCount(compare);
  if (count > compareVariants.max) return [];
  const { loras, mix, without } = compare;
  const baseline = input.loras.filter(
    (lora) => activeLora(lora) && !loras.some(({ name }) => name === lora.name),
  );
  if (count === Number(without)) return without ? [{ ...input, loras: baseline }] : [];
  type Stack = ComposerInput["loras"];
  const choices = loras.map(({ name, strengths }) => {
    const existing = input.loras.find((lora) => lora.name === name);
    return strengths.map((strength) => ({
      triggers: true,
      ...existing,
      name,
      strength,
      enabled: true,
    }));
  });
  const stacks: Stack[] =
    mix && choices.length
      ? choices.reduce<Stack[]>(
          (stacks, group) => stacks.flatMap((stack) => group.map((lora) => [...stack, lora])),
          [[]],
        )
      : choices.flatMap((group) => group.map((lora) => [lora]));
  return [...(without ? [[]] : []), ...stacks].map((stack) => ({
    ...input,
    loras: [...baseline, ...stack],
  }));
}

export const randomSeed = () => String(Math.floor(Math.random() * 2 ** 32));

export const ownSeed = (seed: unknown) => (/^\d+$/.test(String(seed)) ? String(seed) : "");

/** `seeds` grown with random ones or cut to `count`. */
export function moreSeeds(seeds: string[], count: number) {
  const next = seeds.slice(0, count);
  while (next.length < count) next.push(randomSeed());
  return next;
}

const promptLines = (prompt: string) =>
  prompt
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** `input` once per line of its prompt. */
const promptInputs = (input: ComposerInput) =>
  promptLines(input.prompt).map((prompt) => ({ ...input, prompt }));

/**
 * Each variant `draft` compares as it runs, all on the draft's settings but what is compared; just
 * the draft outside a comparison. `model` moves an input to a profile, if it is still offered.
 */
export function draftVariants(
  { input, references, compare }: Pick<Draft, "input" | "references" | "compare">,
  model: (input: ComposerInput, profileId: string) => ComposerInput | undefined,
): Variant[] {
  const each = (inputs: ComposerInput[]) => inputs.map((one) => ({ input: one, references }));
  if (!compare) return [{ input, references }];
  switch (compare.axis) {
    case "Seed":
      return each([input.seed, ...compare.seeds].map((seed) => ({ ...input, seed })));
    case "Prompt":
      return each(promptInputs(input));
    case "Model":
      return each([
        input,
        ...compare.profileIds.flatMap((profileId) => model(input, profileId) ?? []),
      ]);
    case "LoRA":
    case "LoRA Strength":
      return each(loraInputs(input, compare));
    case "Resolution":
      return each(
        compare.sizes.map((size) =>
          compare.native
            ? { ...input, resolution: size }
            : { ...input, resolutionTier: size as Resolution },
        ),
      );
    default:
      return compare.variants.map(({ changes, references: own, label }) => ({
        input: { ...input, ...changes },
        references: own ?? references,
        ...(label && { label }),
      }));
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const placedReferences = ({ references }: Variant) => references.map(referenceAsset);

/**
 * `draft` comparing `variants` as they are: the first becomes the draft, and each other keeps only
 * the settings that set the variants apart, so the rest follows the draft. One variant ends it.
 */
export function setVariants<T extends Draft>(draft: T, variants: Variant[]): T {
  const [first] = variants;
  const base = { ...draft, input: first.input, references: first.references };
  if (variants.length < 2) return { ...base, compare: undefined };
  const keys = [...new Set(variants.flatMap(({ input }) => Object.keys(input)))].filter((key) =>
    variants.some(({ input }) => !same(input[key], first.input[key])),
  );
  const baseReferences = placedReferences(first);
  const ownReferences = variants.some(
    (variant) => !same(placedReferences(variant), baseReferences),
  );
  return {
    ...base,
    compare: {
      variants: variants.map(({ input, references, label }, index) => ({
        changes: index ? Object.fromEntries(keys.map((key) => [key, input[key]])) : {},
        ...(index && ownReferences ? { references } : {}),
        ...(label && { label }),
      })),
    },
  };
}

/** Each variant's seed as it runs: its own, else the first variant's that has one, else random (""). */
export function runSeeds(variants: Variant[]) {
  const own = variants.map(({ input }) => ownSeed(input.seed));
  const shared = own.find(Boolean) ?? "";
  return own.map((seed) => seed || shared);
}

/**
 * Each variant named by what sets it apart from the others ("Flux Dev · 30 Steps"), or by its
 * letter when nothing recorded here does. Its first part is its title, the rest its subtitle.
 */
export function variantLabels(
  variants: Variant[],
  names: { profile: (input: ComposerInput) => string; lora: (name: string) => string },
) {
  const enabled = (input: ComposerInput) => input.loras.filter(activeLora);
  const strength = (input: ComposerInput, name: string) =>
    enabled(input).find((lora) => lora.name === name)?.strength;
  const loraNames = [
    ...new Set(variants.flatMap(({ input }) => enabled(input).map((l) => l.name))),
  ];
  const changedLoras = loraNames.filter(
    (name) => new Set(variants.map(({ input }) => strength(input, name))).size > 1,
  );
  const prompts = variants.map(({ input }) => JSON.stringify([input.prompt, input.negative]));
  const seeds = runSeeds(variants);
  type Facet = (variant: Variant, index: number) => string;
  const differs = (facet: Facet) =>
    new Set(variants.map((variant, index) => facet(variant, index))).size > 1;
  const profile: Facet = ({ input }) => names.profile(input);
  const steps: Facet = ({ input }) => plural(Number(input.steps), "Step");
  // Another profile brings its own settings, so they name a variant only on the same profile.
  const settings: Facet[] = differs(profile)
    ? []
    : [
        ({ input }) => `Guidance ${input.cfg}`,
        ({ input }) =>
          typeof input.resolution === "string" && input.resolution
            ? input.resolution.toUpperCase()
            : input.resolutionTier || `${input.width}×${input.height}`,
      ];
  const facets: Facet[] = [
    profile,
    (_, index) => `Prompt ${letter(prompts.indexOf(prompts[index]))}`,
    ({ input }) =>
      changedLoras
        .flatMap((name) => {
          const value = strength(input, name);
          return value === undefined ? [] : [`${names.lora(name)} ${value}`];
        })
        .join(", ") ||
      (changedLoras.length ? `Without Selected ${changedLoras.length > 1 ? "LoRAs" : "LoRA"}` : ""),
    steps,
    ...settings,
    (_, index) => `Seed ${seeds[index]}`,
  ];
  // References name variants only when nothing else does.
  const references: Facet = ({ references }) => plural(references.length, "Reference");
  const differing = facets.filter(differs);
  if (!differing.length && differs(references)) differing.push(references);
  return variants.map(
    (variant, index) =>
      variant.label ||
      differing
        .map((facet) => facet(variant, index))
        .join(" · ")
        .slice(0, 80) ||
      `Variant ${letter(index)}`,
  );
}
