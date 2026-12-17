import type { CompareComparison, CompareVariant, StoreMedia } from "../../api/types.gen";
import { contrast } from "../gallery/differences";

/** One side: a result of a variant, or the variant alone while it has none. */
export type Side = {
  key: string;
  variant: CompareVariant;
  media?: StoreMedia;
  /**
   * The variant's label, what sets its result apart or its model's name, numbered where a variant
   * made several results.
   */
  label: string;
};

/** The variants' results side by side, once each has one. */
export const firstResults = (c: CompareComparison) => {
  const firsts = (c.variants ?? []).map((v) => v.media?.[0]);
  return firsts.length > 1 && firsts.every(Boolean) ? (firsts as StoreMedia[]) : undefined;
};

/** Variants that would share a name add their letter. */
function names(c: CompareComparison, modelName: (id: string) => string) {
  const variants = c.variants ?? [];
  const results = firstResults(c),
    differ = results ? contrast(results).names : [];
  const all = variants.map((v, i) => v.label || differ[i] || modelName(v.model) || "Variant");
  return all.map((n, i) =>
    all.indexOf(n) === all.lastIndexOf(n) ? n : `${n} ${String.fromCharCode(65 + i)}`,
  );
}

/** Each variant's results in order, or the variant alone while it has none. */
export function sidesOf(c: CompareComparison, modelName: (id: string) => string): Side[] {
  const variants = c.variants ?? [];
  const label = names(c, modelName);
  return variants.flatMap((variant, i) => {
    const media = variant.media ?? [];
    if (!media.length) return [{ key: `v${variant.position}`, variant, label: label[i] }];
    return media.map((m, n) => ({
      key: `m${m.id}`,
      variant,
      media: m,
      label: media.length > 1 ? `${label[i]} · ${n + 1}` : label[i],
    }));
  });
}
