import justifiedLayout from "justified-layout";
import type { StoreJob } from "studio-web/types";

import type { Media } from "../../api/media";
import { dayLabel } from "../../lib/format";

export const GAP = 2;
const HEADING = 40;
/** Target row heights for Small, Medium and Large tiles: [phone, desktop]. */
export const TARGET = { s: [100, 160], m: [150, 240], l: [220, 360] } as const;

/** A grid tile: a result, or one result of a job that is waiting, running or failed. */
export type Cell =
  | { type: "media"; item: Media }
  | { type: "work"; job: StoreJob; index: number; ratio: number };
export type Box = { left: number; width: number; height: number };
export type Row =
  | { type: "heading"; top: number; height: number; label: string; day: string }
  | { type: "tiles"; top: number; height: number; tiles: { cell: Cell; box: Box }[] };

const ratioOf = (c: Cell) =>
  Math.min(2.2, Math.max(0.5, c.type === "media" ? c.item.width / c.item.height : c.ratio));
export const cellKey = (c: Cell) => (c.type === "media" ? c.item.id : -(c.job.id * 100 + c.index));
export const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Justified rows, under a heading per day when `days` is on; work tiles lead Today. */
export function layout(cells: Cell[], width: number, target: number, days: boolean) {
  const groups: { day: string; label: string; cells: Cell[] }[] = [];
  for (const cell of cells) {
    const at = cell.type === "media" ? cell.item.createdAt : Date.now();
    const day = days ? dayKey(at) : "";
    if (groups.at(-1)?.day !== day)
      groups.push({ day, label: days ? dayLabel(at) : "", cells: [] });
    groups.at(-1)!.cells.push(cell);
  }
  const rows: Row[] = [];
  let top = 0;
  for (const g of groups) {
    if (days) {
      rows.push({ type: "heading", top, height: HEADING, label: g.label, day: g.day });
      top += HEADING;
    }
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
        if (rows.at(-1)?.type === "tiles") top += rows.at(-1)!.height + GAP;
        rows.push({ type: "tiles", top, height: box.height, tiles: [] });
        rowTop = box.top;
      }
      (rows.at(-1) as Extract<Row, { type: "tiles" }>).tiles.push({
        cell: g.cells[i],
        box: { left: box.left, width: box.width, height: box.height },
      });
    });
    if (rows.at(-1)?.type === "tiles") top += rows.at(-1)!.height + GAP;
  }
  return { rows, height: top };
}
