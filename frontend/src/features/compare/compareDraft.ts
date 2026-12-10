// Compare in Composer: a comparison as the composer's draft, on its first variant's model and
// settings, comparing along what its variants vary.
import type { CompareRunInput } from "studio-web/types";

import { paramsOf } from "../gallery/MediaDetailsRows";
import { newComparison, promptLines } from "../generation/composer/compare";
import type { CompareSetup, Draft } from "../generation/composer/draft";
import { runDraft } from "../generation/openComposer";

type Variant = NonNullable<CompareRunInput["variants"]>[number];

/** Whether the variants that set a field set it differently; a model's default isn't a choice. */
const varies = (variants: Variant[], read: (variant: Variant) => unknown) =>
  new Set(
    variants.flatMap((variant) => (read(variant) == null ? [] : [JSON.stringify(read(variant))])),
  ).size > 1;
const field = (name: "prompt" | "size") => (variant: Variant) => variant.settings?.[name];

/** A variant's LoRAs as name and strength. */
const loras = (variant: Variant) =>
  (variant.settings?.loras ?? []).map(({ name, strength }) => ({ name, strength }));

/** What the variants vary, with the choices that set it up again. */
function setupOf(input: CompareRunInput, variants: Variant[]): Partial<CompareSetup> {
  if (varies(variants, (variant) => variant.model))
    return { axis: "model", models: [...new Set(variants.map((variant) => variant.model))] };
  if (varies(variants, field("prompt"))) return { axis: "prompt" };
  if (varies(variants, field("size")))
    return {
      axis: "size",
      sizes: [...new Set(variants.flatMap((each) => field("size")(each) ?? []).map(String))],
    };
  // Without the LoRAs is a choice of its own.
  if (new Set(variants.map((variant) => JSON.stringify(loras(variant)))).size > 1) {
    const names = [
      ...new Set(variants.flatMap((variant) => loras(variant).map(({ name }) => name))),
    ];
    return {
      axis: "lora",
      loras: names.map((name) => ({
        name,
        strengths: [
          ...new Set(
            variants.flatMap((variant) =>
              loras(variant).flatMap((lora) => (lora.name === name ? [lora.strength] : [])),
            ),
          ),
        ],
      })),
      without: variants.some((variant) => !loras(variant).length),
    };
  }
  return { axis: "seed", seeds: Math.max(2, input.variants?.length ?? 2) };
}

/** The comparison's draft; a video comparison stages its first variant alone. */
export function comparisonDraft(input: CompareRunInput): Draft {
  const variants = input.variants ?? [];
  const [first] = variants;
  const kind = first?.kind.endsWith("video") ? "video" : "image";
  const setup = setupOf(input, variants);
  const prompt =
    setup.axis === "prompt"
      ? variants.map((variant) => String(field("prompt")(variant) ?? input.prompt)).join("\n")
      : input.prompt;
  const draft = runDraft(
    kind,
    first?.model ?? "",
    prompt,
    paramsOf({ settings: first?.settings ?? {} }),
  );
  // Seeds vary afresh; the others share the first variant's seed.
  if (setup.axis === "seed") delete draft.settings.seed;
  if (
    kind === "video" ||
    !setup.axis ||
    (setup.axis === "prompt" && promptLines(prompt).length < 2)
  )
    return draft;
  return { ...draft, compare: { ...newComparison(setup.axis), ...setup } };
}
