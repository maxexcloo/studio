import type { CompareRunInput, StoreJobInput } from "../../api/types.gen";
import { variantCount } from "../composer/compare";
import { type Compare, switchKind, updateDraft } from "../composer/draft";

type Variant = NonNullable<CompareRunInput["variants"]>[number];
const field = (name: "prompt" | "seed" | "size") => (v: Variant) => v.settings?.[name];
const varies = (variants: Variant[], read: (v: Variant) => string | number | undefined) =>
  new Set(variants.flatMap((v) => (read(v) == null ? [] : [String(read(v))]))).size > 1;
const distinct = (values: (string | number | undefined)[]) => [
  ...new Set(values.flatMap((v) => (v == null ? [] : [String(v)]))),
];

/** A LoRA's strength in a variant, 0 where it has none. */
const strengthOf = (v: Variant, name: string) =>
  String(v.settings?.loras?.find((l) => l.name === name)?.strength ?? 0);

/** The axis the variants vary, with the values that set it up again. */
function axisOf(variants: Variant[]): Compare {
  if (varies(variants, (v) => v.model))
    return { axis: "model", values: distinct(variants.map((v) => v.model)) };
  if (varies(variants, field("prompt")))
    return { axis: "prompt", values: distinct(variants.map(field("prompt"))) };
  if (varies(variants, field("size")))
    return { axis: "size", values: distinct(variants.map(field("size"))) };
  // The LoRAs whose strength changes, each at the strengths it ran at.
  const loras = distinct(variants.flatMap((v) => (v.settings?.loras ?? []).map((l) => l.name)));
  const varied = loras.filter((name) => varies(variants, (v) => strengthOf(v, name)));
  if (varied.length) {
    const on = (v: Variant) => varied.filter((name) => strengthOf(v, name) !== "0");
    return {
      axis: "lora",
      values: [],
      loras: varied.map((name) => ({
        name,
        values: distinct(variants.map((v) => strengthOf(v, name))).filter((s) => s !== "0"),
      })),
      without: variants.some((v) => !on(v).length),
      mix: variants.some((v) => on(v).length > 1),
    };
  }
  return { axis: "seed", values: distinct(variants.map(field("seed"))) };
}

/** Compare in Composer: the first variant's prompt, model and settings, comparing what the variants vary. A video comparison stages its first variant alone. */
export function comparisonDraft(input: CompareRunInput) {
  const variants = input.variants ?? [];
  const [first] = variants;
  const kind = first?.kind.endsWith("video") ? "video" : "image";
  const s: StoreJobInput = first?.settings ?? {};
  const axis = kind === "image" && variants.length > 1 ? axisOf(variants) : null;
  switchKind(kind);
  updateDraft({
    prompt: axis?.axis === "prompt" ? input.prompt : (s.prompt ?? input.prompt),
    model: first?.model ?? "",
    negative: s.negative ?? "",
    size: s.size ?? "",
    seed: s.seed !== undefined && axis?.axis !== "seed" ? String(s.seed) : "",
    steps: s.steps,
    guidance: s.guidance,
    sampler: s.sampler,
    compare: axis && variantCount(axis) > 1 ? axis : null,
  });
}
