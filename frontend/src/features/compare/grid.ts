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
