import type { CompareComparison, CompareVariant, StoreMedia } from "../../../api/types.gen";
import { contrast } from "../../gallery/tile/contrast";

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
  /** Everything its result differs in from the others' ("red boat · 4 Steps · Seed 2"). */
  facts?: string;
};

/** The variants' results side by side, once each has one. */
export const firstResults = (c: CompareComparison) => {
  const firsts = (c.variants ?? []).map((v) => v.media?.[0]);
  return firsts.length > 1 && firsts.every(Boolean) ? (firsts as StoreMedia[]) : undefined;
};

/** The LoRA and strength a label stored as "lora-id 0.8" names. */
export function strengthOfLabel(label: string) {
  const m = /^(.+) (-?\d+(?:\.\d+)?)$/.exec(label);
  return m ? { name: m[1]!, strength: Number(m[2]) } : undefined;
}

/** The one LoRA and strength a side ran at, where another side ran the same LoRA at a different one. */
export function strengthOf(c: CompareComparison, mediaId: number | undefined) {
  const variants = c.variants ?? [];
  const at = variants.findIndex((v) => v.media?.some((m) => m.id === mediaId));
  const ran = variants.map((v) => strengthOfLabel(v.label));
  const won = ran[at];
  if (!won?.strength) return undefined;
  return ran.some((r) => r?.name === won.name && r.strength !== won.strength) ? won : undefined;
}

/**
 * A LoRA strength's label, stored as "lora-id 0.8" (several joined by " + "), by the LoRA's Library
 * name with strength leading so narrow columns never cut the strength off: "0.8 · Detail Tweaker",
 * or "Without" at 0. Any other label stays as it is.
 */
function loraLabel(label: string, titleOf: (id: string) => string | undefined) {
  const parts = label.split(" + ").map(strengthOfLabel);
  if (!parts.every((p) => p && titleOf(p.name))) return label;
  const on = parts.filter((p) => p!.strength !== 0);
  return on.length ? on.map((p) => `${p!.strength} · ${titleOf(p!.name)}`).join(" + ") : "Without";
}

/**
 * Labels without the parts every one of them holds ("Fast" of "Krea 2 Turbo · Fast · 8 Steps"), so
 * each says only what differs.
 */
export function distinct(labels: string[]) {
  const parts = labels.map((l) => l.split(" · "));
  const shared =
    labels.length > 1 ? parts[0].filter((p) => parts.every((ps) => ps.includes(p))) : [];
  return labels.map((l, i) => parts[i].filter((p) => !shared.includes(p)).join(" · ") || l);
}

/** Names a 0-based variant position as A..Z, AA..AZ, BA... */
const letter = (i: number) => {
  let out = "";
  for (let n = i + 1; n > 0;) {
    n--;
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
};

/** Variants that would share a name add their letter. */
function names(
  c: CompareComparison,
  modelName: (id: string) => string,
  loraTitle: (id: string) => string | undefined,
) {
  const variants = c.variants ?? [];
  const results = firstResults(c),
    differ = results ? contrast(results).names : [];
  const own = distinct(variants.map((v) => v.label));
  const all = variants.map((v, i) => {
    const titleOf = (id: string) => loraTitle(id) ?? v.media?.[0]?.loraNames?.[id];
    return (own[i] && loraLabel(own[i], titleOf)) || differ[i] || modelName(v.model) || "Variant";
  });
  return all.map((n, i) => (all.indexOf(n) === all.lastIndexOf(n) ? n : `${n} ${letter(i)}`));
}

/** Each variant's results in order, or the variant alone while it has none. */
export function sidesOf(
  c: CompareComparison,
  modelName: (id: string) => string,
  loraTitle: (id: string) => string | undefined,
): Side[] {
  const variants = c.variants ?? [];
  const label = names(c, modelName, loraTitle);
  const shown = variants.flatMap((v) => v.media ?? []);
  const facts = shown.length > 1 ? contrast(shown).parts : [];
  // What the side's label already names isn't said again (including LoRA strength pairs where the
  // label formats "0.8 · Name" and contrast formats "Name 0.8").
  const factsOf = (m: StoreMedia, label: string) => {
    const segments = label.split(" · ");
    const lower = label.toLowerCase();
    return (
      facts[shown.indexOf(m)]
        ?.filter((p) => {
          if (segments.includes(p.short) || lower.includes(p.short.toLowerCase())) return false;
          if (p.label === "LoRA") {
            if (label === "Without" && p.value === "None") return false;
            const match = /^(.+) (-?\d+(?:\.\d+)?)$/.exec(p.value);
            if (match && lower.includes(match[1]!.toLowerCase()) && lower.includes(match[2]!))
              return false;
          }
          return true;
        })
        .map((p) => p.text)
        .join(" · ") || undefined
    );
  };
  return variants.flatMap((variant, i) => {
    const media = variant.media ?? [];
    if (!media.length) return [{ key: `v${variant.position}`, variant, label: label[i] }];
    return media.map((m, n) => ({
      key: `m${m.id}`,
      variant,
      media: m,
      label: media.length > 1 ? `${label[i]} · ${n + 1}` : label[i],
      facts: factsOf(m, label[i]!),
    }));
  });
}
