import type { CompareRunInput, JSONValue } from "studio-web/types";

import { type Compare, switchKind, updateDraft } from "../composer/draft";

type Variant = NonNullable<CompareRunInput["variants"]>[number];
const field = (name: string) => (v: Variant) => v.settings?.[name];
const varies = (variants: Variant[], read: (v: Variant) => JSONValue | undefined) =>
  new Set(variants.flatMap((v) => (read(v) == null ? [] : [JSON.stringify(read(v))]))).size > 1;
const distinct = (values: (JSONValue | undefined)[]) => [
  ...new Set(values.flatMap((v) => (v == null ? [] : [String(v)]))),
];

/** The axis the variants vary, with the values that set it up again. */
function axisOf(variants: Variant[]): Compare {
  if (varies(variants, (v) => v.model))
    return { axis: "model", values: distinct(variants.map((v) => v.model)) };
  if (varies(variants, field("prompt")))
    return { axis: "prompt", values: distinct(variants.map(field("prompt"))) };
  if (varies(variants, field("size")))
    return { axis: "size", values: distinct(variants.map(field("size"))) };
  return { axis: "seed", values: distinct(variants.map(field("seed"))) };
}

/** Compare in Composer: the first variant's prompt, model and settings, comparing what the variants vary. A video comparison stages its first variant alone. */
export function comparisonDraft(input: CompareRunInput) {
  const variants = input.variants ?? [];
  const [first] = variants;
  const kind = first?.kind.endsWith("video") ? "video" : "image";
  const s = first?.settings ?? {};
  const axis = kind === "image" && variants.length > 1 ? axisOf(variants) : null;
  switchKind(kind);
  updateDraft({
    prompt: axis?.axis === "prompt" ? input.prompt : String(s.prompt ?? input.prompt),
    model: first?.model ?? "",
    negative: typeof s.negative_prompt === "string" ? s.negative_prompt : "",
    size: typeof s.size === "string" ? s.size : "",
    seed: typeof s.seed === "number" && axis?.axis !== "seed" ? String(s.seed) : "",
    steps: typeof s.num_inference_steps === "number" ? s.num_inference_steps : undefined,
    guidance: typeof s.guidance_scale === "number" ? s.guidance_scale : undefined,
    sampler: typeof s.sampler === "string" ? s.sampler : undefined,
    compare: axis && axis.values.length > 1 ? axis : null,
  });
}
