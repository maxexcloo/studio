import { desktop } from "./viewport";

/** Columns across a grid of tiles, as Zoom sets them: [phone, desktop]. */
export type Columns = [number, number];
/** The column range: [phone, desktop], each [fewest, most]. */
const RANGE = [
  [1, 4],
  [2, 8],
] as const;
/** The column range on this device. */
export const columnRange = () => RANGE[desktop() ? 1 : 0];
/** The columns on this device, within its range. */
export const columnsOn = (columns: Columns) =>
  Math.min(columnRange()[1], Math.max(columnRange()[0], columns[desktop() ? 1 : 0]));
/** `columns` with this device's set to `n`, within its range. */
export function withColumns(columns: Columns, n: number): Columns {
  const [min, max] = columnRange();
  const next = [...columns] as Columns;
  next[desktop() ? 1 : 0] = Math.min(max, Math.max(min, n));
  return next;
}
