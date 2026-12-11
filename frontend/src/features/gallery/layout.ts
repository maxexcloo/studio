import type { StoreJob, StoreMedia } from "../../api/types.gen";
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

/** A grid tile: a result, or one result of a job that is waiting, running or failed. */
export type Cell =
  | { type: "media"; item: StoreMedia }
  | { type: "work"; job: StoreJob; index: number; ratio: number };
/** Where a tile sits in its band. */
export type Box = { left: number; top: number; width: number; height: number };
export type Placed = { cell: Cell; box: Box };
/** A band of the masonry: the tiles starting in it and the day headings in it, positioned within it. */
export type Row = {
  top: number;
  height: number;
  tiles: Placed[];
  headings: { top: number; height: number; label: string }[];
};

// Items without a known size (and odd aspect strings) lay out square.
const ratioOf = (c: Cell) =>
  Math.min(2.2, Math.max(0.5, (c.type === "media" ? c.item.width / c.item.height : c.ratio) || 1));
export const cellKey = (c: Cell) => (c.type === "media" ? c.item.id : -(c.job.id * 100 + c.index));
const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * A masonry of lanes: each tile joins the leftmost of the shortest lanes, under a `heading`-tall
 * heading per day unless it is 0; work tiles lead Today. A tile with a line (by item id) leaves room
 * for it. `tops` and `days` give each tile's and each day's place in the whole.
 */
export function layout(
  cells: Cell[],
  width: number,
  target: number,
  heading: number,
  lines: ReadonlyMap<number, string> = new Map(),
) {
  const columns = Math.max(1, Math.round((width + GAP) / (target + GAP)));
  const lane = (width - GAP * (columns - 1)) / columns;
  const days = heading > 0;
  const placed: { cell: Cell; box: Box }[] = [];
  const heads: { top: number; height: number; label: string }[] = [];
  const tops = new Map<number, number>();
  const dayTops = new Map<string, number>();
  let lanes: number[] = [];
  let day: string | undefined;
  for (const cell of cells) {
    const at = cell.type === "media" ? cell.item.createdAt : Date.now();
    const key = days ? dayKey(at) : "";
    if (key !== day) {
      const top = day === undefined ? 0 : Math.max(...lanes);
      day = key;
      if (days) {
        heads.push({ top, height: heading, label: dayLabel(at) });
        dayTops.set(key, top);
      }
      lanes = Array(columns).fill(top + (days ? heading : 0));
    }
    // Lanes within a gap of the shortest count as level, so a few pixels' difference doesn't
    // send a tile under the shorter lanes and leave a hole at the left.
    const shortest = Math.min(...lanes);
    const at2 = lanes.findIndex((t) => t <= shortest + GAP);
    const height = lane / ratioOf(cell);
    const line =
      cell.type === "media" && lane >= LINE_MIN_WIDTH && lines.has(cell.item.id) ? LINE : 0;
    placed.push({
      cell,
      box: { left: at2 * (lane + GAP), top: lanes[at2], width: lane, height },
    });
    tops.set(cellKey(cell), lanes[at2]);
    lanes[at2] += height + line + GAP;
  }
  const height = placed.length ? Math.max(...lanes) - GAP : 0;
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
