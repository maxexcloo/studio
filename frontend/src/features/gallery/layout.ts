import type { StoreMedia } from "../../api/types.gen";
import { dayLabel } from "../../lib/format";

const GAP = 2;
/** Day heading heights: [phone, desktop]. */
export const HEADING = [28, 40] as const;
/** The height of a tile's Differences line. */
export const LINE = 18;
/** Tiles narrower than this leave the line out. */
export const LINE_MIN_WIDTH = 150;
/** The height of a band, the unit the grid virtualises; taller than any tile's reach into the next. */
export const BAND = 800;
/** Target lane widths for Small, Medium and Large tiles: [phone, desktop]. */
export const TARGET = { s: [120, 180], m: [190, 260], l: [390, 400] } as const;

/** A grid tile: a finished result. */
export type Cell = { type: "media"; item: StoreMedia };
/** Where a tile sits in its band. */
export type Box = { left: number; top: number; width: number; height: number };
export type Placed = { cell: Cell; box: Box };
/** A band of the masonry: the tiles starting in it and the day headings in it, positioned within it. */
export type Row = {
  top: number;
  height: number;
  tiles: Placed[];
  headings: { top: number; height: number; label: string; left?: number; width?: number }[];
};

// Items without a known size (and odd aspect strings) lay out square.
const ratioOf = (c: Cell) => Math.min(2.2, Math.max(0.5, c.item.width / c.item.height || 1));
export const cellKey = (c: Cell) => c.item.id;
const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * A masonry of lanes: each tile joins the leftmost of the shortest lanes, under a `heading`-tall
 * heading per day unless it is 0. A tile with a line (by item id) leaves room
 * for it. `tops` and `days` give each tile's and each day's place in the whole.
 */
export function layout(
  cells: Cell[],
  width: number,
  target: number,
  heading: number,
  lines: ReadonlyMap<number, string> = new Map(),
  compact = false,
) {
  const columns = Math.max(1, Math.round((width + GAP) / (target + GAP)));
  const lane = (width - GAP * (columns - 1)) / columns;
  const days = heading > 0;
  const placed: { cell: Cell; box: Box }[] = [];
  const heads: { top: number; height: number; label: string; left?: number; width?: number }[] = [];
  const tops = new Map<number, number>();
  const dayTops = new Map<string, number>();
  const lineOf = (cell: Cell) => (lane >= LINE_MIN_WIDTH && lines.has(cell.item.id) ? LINE : 0);
  // Each run of cells from one day (every cell, without day headings).
  const groups: { key: string; at: number; cells: Cell[] }[] = [];
  for (const cell of cells) {
    const at = cell.item.createdAt;
    const key = days ? dayKey(at) : "";
    if (groups.at(-1)?.key === key) groups.at(-1)!.cells.push(cell);
    else groups.push({ key, at, cells: [cell] });
  }
  let bottom = 0;
  // Compact days: a day that fits one row shares it with the days after it, each keeping its heading.
  let shared: { top: number; used: number; bottom: number } | undefined;
  for (const g of groups) {
    if (compact && days && g.cells.length <= columns) {
      if (!shared || shared.used + g.cells.length > columns)
        shared = { top: bottom, used: 0, bottom };
      const left = shared.used * (lane + GAP);
      heads.push({
        top: shared.top,
        height: heading,
        label: dayLabel(g.at),
        left,
        width: g.cells.length * (lane + GAP) - GAP,
      });
      dayTops.set(g.key, shared.top);
      for (const cell of g.cells) {
        const height = lane / ratioOf(cell);
        const top = shared.top + heading;
        placed.push({
          cell,
          box: { left: shared.used * (lane + GAP), top, width: lane, height },
        });
        tops.set(cellKey(cell), top);
        shared.bottom = Math.max(shared.bottom, top + height + lineOf(cell) + GAP);
        shared.used++;
      }
      bottom = shared.bottom;
      continue;
    }
    shared = undefined;
    if (days) {
      heads.push({ top: bottom, height: heading, label: dayLabel(g.at) });
      dayTops.set(g.key, bottom);
    }
    const lanes: number[] = Array(columns).fill(bottom + (days ? heading : 0));
    for (const cell of g.cells) {
      // Lanes within a gap of the shortest count as level, so a few pixels' difference doesn't
      // send a tile under the shorter lanes and leave a hole at the left.
      const shortest = Math.min(...lanes);
      const at2 = lanes.findIndex((t) => t <= shortest + GAP);
      const height = lane / ratioOf(cell);
      placed.push({
        cell,
        box: { left: at2 * (lane + GAP), top: lanes[at2], width: lane, height },
      });
      tops.set(cellKey(cell), lanes[at2]);
      lanes[at2] += height + lineOf(cell) + GAP;
    }
    bottom = Math.max(...lanes);
  }
  const height = placed.length ? bottom - GAP : 0;
  const rows: Row[] = Array.from({ length: Math.ceil(height / BAND) }, (_, i) => ({
    top: i * BAND,
    height: Math.min(BAND, height - i * BAND),
    tiles: [],
    headings: [],
  }));
  const band = (top: number) => rows[Math.min(rows.length - 1, Math.floor(top / BAND))];
  for (const p of placed) {
    const row = band(p.box.top);
    row.tiles.push({
      cell: p.cell,
      box: { ...p.box, top: p.box.top - row.top },
    });
  }
  for (const h of heads) {
    const row = band(h.top);
    row.headings.push({ ...h, top: h.top - row.top });
  }
  return { rows, height, tops, days: dayTops };
}
