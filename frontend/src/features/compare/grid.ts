import type { CompareComparison } from "../../api/types.gen";
import type { Side } from "../viewer/compare/compare-sides";

/** A comparison's prompts and seeds down the side, its models across and the sides each pair made. */
export type Matrix = {
  models: string[];
  rows: { key: string; prompt: string; name: string; cells: Side[][] }[];
  /** The models with images waiting to be chosen, and how many each has. */
  held: Record<string, number>;
};

/** The matrix a comparison makes, or nothing where it varies only its models or only something else. */
export function matrixOf(c: CompareComparison, sides: Side[]): Matrix | undefined {
  const variants = c.variants ?? [];
  const models = [...new Set(variants.map((v) => v.model))];
  const prompts = [...new Set(variants.map((v) => v.prompt))];
  const rowOf = (v: { prompt: string; seed?: number | string }) =>
    `${prompts.indexOf(v.prompt)}:${v.seed}`;
  const first = new Map(variants.map((v) => [rowOf(v), v]));
  // Its models share prompts and seeds, where existing images compared as they are share neither.
  if (first.size < 2 || !variants.some((v) => first.get(rowOf(v))!.model !== v.model))
    return undefined;
  const count = new Map<string, number>();
  const rows = [...first]
    .toSorted(([, a], [, b]) => prompts.indexOf(a.prompt) - prompts.indexOf(b.prompt))
    .map(([key, v]) => {
      const nth = (count.get(v.prompt) ?? 0) + 1;
      count.set(v.prompt, nth);
      return { key, prompt: v.prompt, nth };
    });
  const held: Record<string, number> = {};
  for (const v of variants) if (v.status === "held") held[v.model] = (held[v.model] ?? 0) + 1;
  return {
    models,
    held,
    rows: rows.map(({ key, prompt, nth }) => ({
      key,
      prompt,
      name: [
        prompts.length > 1 ? `Prompt ${prompts.indexOf(prompt) + 1}` : "",
        count.get(prompt)! > 1 ? `Image ${nth}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      cells: models.map((m) =>
        sides.filter((s) => s.variant.model === m && rowOf(s.variant) === key),
      ),
    })),
  };
}

/** A cell's least media width before the grid scrolls instead of shrinking it. */
const LEAST = 160;

/**
 * The columns that show `count` cells of `aspect` (width over height) largest inside a box, each
 * under a `label` row with `gap` between them, and a cell's width. Where the largest would still be
 * under the least width, the cells take as many columns as hold that width and the grid scrolls.
 */
export function fit(
  count: number,
  width: number,
  height: number,
  aspect: number,
  gap: number,
  label: number,
) {
  const across = (columns: number) => (width - gap * (columns - 1)) / columns;
  let best = { columns: 1, width: 0 };
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const fitted = Math.floor(
      Math.min(across(columns), ((height - gap * (rows - 1)) / rows - label) * aspect),
    );
    if (fitted > best.width) best = { columns, width: fitted };
  }
  if (best.width >= LEAST) return best;
  const columns = Math.max(1, Math.floor((width + gap) / (LEAST + gap)));
  return { columns, width: Math.floor(across(columns)) };
}
