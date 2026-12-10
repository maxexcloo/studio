import justifiedLayout from "justified-layout";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { dayLabel } from "../../lib/format";

export const GAP = 2;
/** Day heading heights: [phone, desktop]. */
export const HEADING = [28, 40] as const;
/** The height of a tile's Differences line. */
export const LINE = 18;
/** Target row heights for Small, Medium and Large tiles: [phone, desktop]. */
export const TARGET = { s: [100, 160], m: [150, 240], l: [220, 360] } as const;

/** A grid tile: a result, or one result of a job that is waiting, running or failed. */
export type Cell =
  | { type: "media"; item: StoreMedia }
  | { type: "work"; job: StoreJob; index: number; ratio: number };
export type Box = { left: number; width: number; height: number };
export type Row =
  | { type: "heading"; top: number; height: number; label: string; day: string }
  | { type: "tiles"; top: number; height: number; tiles: { cell: Cell; box: Box }[] };

// Items without a known size (and odd aspect strings) lay out square.
const ratioOf = (c: Cell) =>
  Math.min(2.2, Math.max(0.5, (c.type === "media" ? c.item.width / c.item.height : c.ratio) || 1));
export const cellKey = (c: Cell) => (c.type === "media" ? c.item.id : -(c.job.id * 100 + c.index));
export const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Justified rows, under a `heading`-tall heading per day unless it is 0; work tiles lead Today. A row whose tiles have a line (by item id) grows to hold it. */
export function layout(
  cells: Cell[],
  width: number,
  target: number,
  heading: number,
  lines: ReadonlyMap<number, string> = new Map(),
) {
  const days = heading > 0;
  const groups: { day: string; label: string; cells: Cell[] }[] = [];
  for (const cell of cells) {
    const at = cell.type === "media" ? cell.item.createdAt : Date.now();
    const day = days ? dayKey(at) : "";
    if (groups.at(-1)?.day !== day)
      groups.push({ day, label: days ? dayLabel(at) : "", cells: [] });
    groups.at(-1)!.cells.push(cell);
  }
  const rows: Row[] = [];
  for (const g of groups) {
    if (days) rows.push({ type: "heading", top: 0, height: heading, label: g.label, day: g.day });
    let rowTop = -1;
    justifiedLayout(g.cells.map(ratioOf), {
      containerWidth: width,
      targetRowHeight: target,
      boxSpacing: GAP,
      containerPadding: 0,
      maxNumRows: Infinity,
      showWidows: true,
    }).boxes.forEach((box, i) => {
      if (box.top !== rowTop) {
        rows.push({ type: "tiles", top: 0, height: box.height, tiles: [] });
        rowTop = box.top;
      }
      const row = rows.at(-1) as Extract<Row, { type: "tiles" }>;
      row.tiles.push({
        cell: g.cells[i],
        box: { left: box.left, width: box.width, height: box.height },
      });
    });
  }
  let top = 0;
  for (const row of rows) {
    row.top = top;
    if (row.type === "tiles") {
      const lined = row.tiles.some((t) => t.cell.type === "media" && lines.has(t.cell.item.id));
      if (lined) row.height += LINE;
      top += row.height + GAP;
    } else top += row.height;
  }
  return { rows, height: top };
}
