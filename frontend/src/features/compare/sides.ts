import type { CompareComparison, CompareVariant, StoreMedia } from "../../api/types.gen";

/** One side: a result of a variant, or the variant alone while it has none. */
export type Side = {
  key: string;
  variant: CompareVariant;
  media?: StoreMedia;
  /** The variant's label or its model's name, numbered where a variant made several results. */
  label: string;
};

/** Variants that would share a name add their letter. */
function names(variants: CompareVariant[], modelName: (id: string) => string) {
  const all = variants.map((v) => v.label || modelName(v.model) || "Variant");
  return all.map((n, i) =>
    all.indexOf(n) === all.lastIndexOf(n) ? n : `${n} ${String.fromCharCode(65 + i)}`,
  );
}

/** Each variant's results in order, or the variant alone while it has none. */
export function sidesOf(c: CompareComparison, modelName: (id: string) => string): Side[] {
  const variants = c.variants ?? [];
  const label = names(variants, modelName);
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
