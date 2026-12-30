import type { CompareRunInput, StoreJobInput } from "../../api/types.gen";
import { variantCount } from "../composer/compare/compare";
import { shownIn } from "../composer/draft/character-prompt";
import { type Compare, composeDraft, settled } from "../composer/draft/draft";
import { aspectOf } from "../models/profile";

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
  const row = (v: Variant) => `${v.settings?.seed} ${v.settings?.prompt}`;
  const shared = variants.some((v) =>
    variants.some((other) => other.model !== v.model && row(other) === row(v)),
  );
  if (shared && varies(variants, row)) {
    const prompts = distinct(variants.map(field("prompt")));
    return {
      axis: "matrix",
      values: prompts,
      models: distinct(variants.map((v) => v.model)),
      count: Math.max(1, distinct(variants.map(field("seed"))).length),
      scout: true,
    };
  }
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

/**
 * Compare in Composer: a draft with the first variant's prompt, model, references and settings,
 * comparing what the variants vary. A video comparison stages its first variant alone.
 */
export function comparisonDraft(input: CompareRunInput) {
  // A variant leaves out the prompt it shares with the comparison.
  const variants = (input.variants ?? []).map((v) => ({
    ...v,
    settings: { ...v.settings, prompt: v.settings?.prompt ?? input.prompt },
  }));
  const [first] = variants;
  const kind = first?.kind.endsWith("video") ? "video" : "image";
  const s: StoreJobInput = first?.settings ?? {};
  const axis = kind === "image" && variants.length > 1 ? axisOf(variants) : null;
  // Every LoRA compared joins the stack, which holds its trigger words.
  const loras = (axis?.axis === "lora" ? variants : [first]).flatMap(
    (v) => v?.settings.loras ?? [],
  );
  const [w = 0, h = 0] = (s.size ?? "").split("x").map(Number);
  const shape = s.aspect || (w && h && aspectOf(w, h));
  composeDraft(kind, {
    ...settled(kind, {
      ...s,
      loras: loras.filter((l, i) => loras.findIndex((x) => x.name === l.name) === i),
    }),
    prompt: axis?.axis === "prompt" ? input.prompt : (s.prompt ?? input.prompt),
    model: first?.model ?? "",
    ...(shape && { aspect: shape }),
    seed:
      s.seed !== undefined && axis?.axis !== "seed" && axis?.axis !== "matrix"
        ? String(s.seed)
        : "",
    transparent: s.background === "transparent",
    speed: s.speed,
    mask: s.mask ?? "",
    upscale: !!s.upscaleAfter,
    upscaleModel: s.upscaleModel,
    upscaleSize: s.upscaleSize,
    upscaleStrength: s.upscaleStrength ?? undefined,
    enhance: s.enhance,
    enhanceAddOns: s.enhanceAddOns ?? undefined,
    characters: shownIn(s.characters),
    compare: axis && variantCount(axis) > 1 ? axis : null,
  });
}
