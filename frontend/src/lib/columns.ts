import { desktop, sideways, wide } from "./viewport";

/**
 * Columns across a grid of tiles, as Zoom sets them: [phone, desktop, phone held sideways]. One
 * left unset takes its device's default.
 */
export type Columns = [number, (number | null)?, (number | null)?];
/** The column range: [phone, desktop, phone held sideways], each [fewest, most]. */
const RANGE = [
  [1, 4],
  [2, 8],
  [2, 6],
] as const;
const slot = () => (desktop() ? 1 : sideways() ? 2 : 0);
/** The column range on this device. */
export const columnRange = () => RANGE[slot()];
/**
 * The columns on this device, within its range: until zoomed, 5 on a wide desktop, 3 on a narrow
 * one or in a `dialog`, and 4 on a phone held sideways.
 */
export const columnsOn = (columns: Columns, dialog = false) =>
  Math.min(
    columnRange()[1],
    Math.max(columnRange()[0], columns[slot()] ?? (desktop() ? (wide() && !dialog ? 5 : 3) : 4)),
  );
/** `columns` with this device's set to `n`, within its range. */
export function withColumns(columns: Columns, n: number): Columns {
  const [min, max] = columnRange();
  const next = [...columns] as Columns;
  next[slot()] = Math.min(max, Math.max(min, n));
  return next;
}
