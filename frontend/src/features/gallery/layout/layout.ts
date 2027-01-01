import type { StoreMedia } from "../../../api/types.gen";

/** Day heading heights: [phone, desktop]. */
export const HEADING = [28, 40] as const;
/** The height of a tile's differences line. */
export const LINE = 18;
/**
 * The gap between tiles and a line's height, which Appearance's Density and Size change; `square`
 * lays tiles out as a phone's photo grid, even squares edge to edge without gaps, and `even` as
 * even squares keeping the gap.
 */
const METRICS = { gap: 6, line: LINE };
/** Tiles narrower than this leave the line out. */
export const LINE_MIN_WIDTH = 150;
/** The height of a band, the unit the grid virtualises; taller than any tile's reach into the next. */
export const BAND = 800;

/** The day `y` down a layout and how far through it that is, the days sharing a row following on from one another. */
export function dayAt({ days, height }: Pick<Layout, "days" | "height">, y: number) {
  let row: string[] = [],
    from = 0,
    to = height;
  for (const [day, top] of days) {
    if (top > y) {
      to = top;
      break;
    }
    row = row.length && top === from ? [...row, day] : [day];
    from = top;
  }
  if (!row.length) return undefined;
  const at = Math.min(1, (y - from) / Math.max(1, to - from)) * row.length,
    i = Math.min(row.length - 1, Math.floor(at));
  return { day: row[i]!, f: at - i };
}

/**
 * The rows a page not shown yet draws, for a view `height` tall: its first screen, and what lies
 * around `place`, where it was left, as it may be drawn before it can scroll there.
 */
export function rowsAhead(
  rows: readonly { top: number; height: number }[],
  height: number,
  place: number,
) {
  const last = rows.at(-1);
  // A list since shortened scrolls no further than its end.
  const top = Math.min(place, Math.max(0, (last ? last.top + last.height : 0) - height));
  return rows.flatMap((r, i) =>
    // The place is the scroller's, a little further down than the grid's own.
    r.top < height || (r.top < top + height && r.top + r.height > top - height / 2) ? [i] : [],
  );
}

/**
 * A grid tile: a finished result, the pile it was dealt out from, whose day it keeps, and the
 * heading it lists under, last and in place of its day's, where it has one.
 */
export type Cell = { item: StoreMedia; from?: StoreMedia; under?: string };
/** What heads those items a search found for holding most of its words, not all. */
export const CLOSE = "Close Matches";
/** Where a tile sits in its band. */
export type Box = { left: number; top: number; width: number; height: number };
type Placed = { cell: Cell; box: Box };
/** A band of the masonry: the tiles starting in it and the day headings in it, positioned within it. */
type Row = {
  top: number;
  height: number;
  tiles: Placed[];
  /** A heading's day by a time in it, or the `label` it lists under instead. */
  headings: {
    top: number;
    height: number;
    at: number;
    label?: string;
    left?: number;
    width?: number;
  }[];
};

const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

type Shared = { top: number; used: number; bottom: number };
/** The masonry's state before a cell, which a later layout can carry on from. */
type Mark = {
  bottom: number;
  /** The row days that fit one share. */
  shared?: Shared;
  /** The current day's key and first cell, and its lanes while its tiles stack in them. */
  key?: string;
  start: number;
  lanes?: number[];
  /** How many days had begun. */
  days: number;
};

export type Layout = {
  rows: Row[];
  height: number;
  tops: Map<number, number>;
  days: Map<string, number>;
  /** What a later layout carries on from. */
  resume: {
    params: string;
    cells: Cell[];
    lines: ReadonlyMap<number, string>;
    keys: string[];
    placed: Placed[];
    heads: Row["headings"];
    dayTops: [string, number][];
    marks: (Mark | undefined)[];
    /** Tiles that start lanes of the shape they had before something above them changed. */
    holds: Map<number, number[]>;
  };
};

/**
 * A masonry of lanes: each tile joins the leftmost of the shortest lanes, under a `heading`-tall
 * heading per day unless it is 0, and a `label`-tall one over those with a heading of their own. A tile with a line (by item id) leaves room
 * for the rows it `wraps` to across the lane. `tops` and `days` give each tile's and each day's place in the whole.
 *
 * Given `prev`, an earlier layout at the same size, it keeps what `prev` laid out for the cells the
 * two share from the start and lays out only the rest, so an appended page costs only itself. A
 * change starting above `hold` (the top of the view) moves the tiles after it only as one, down or
 * up: they start again from the lanes' shape they had, past the changed tiles. With nothing held,
 * it lays them out afresh.
 */
export function layout(
  cells: Cell[],
  width: number,
  columns: number,
  heading: number,
  lines: ReadonlyMap<number, string> = new Map(),
  prev?: Layout,
  wraps: (line: string, width: number) => number = () => 1,
  hold = 0,
  {
    gap: spacing,
    line: lineHeight,
    square = false,
    even = false,
    label = heading,
  }: {
    gap: number;
    line: number;
    square?: boolean;
    even?: boolean;
    label?: number;
  } = METRICS,
): Layout {
  const gap = square ? 0 : spacing;
  const lane = (width - gap * (columns - 1)) / columns;
  // Square tiles meet on whole pixels, so no seam shows between them.
  const across = (at: number) =>
    square
      ? { left: Math.round(at * lane), width: Math.round((at + 1) * lane) - Math.round(at * lane) }
      : { left: at * (lane + gap), width: lane };
  // Items without a known size (and odd aspect strings) lay out square. Heights are whole pixels,
  // so moving the view by a change above lands exactly.
  const ratioOf = (c: Cell) =>
    square || even ? 1 : Math.min(2.2, Math.max(0.5, c.item.width / c.item.height || 1));
  const days = heading > 0;
  // A day's last row of half the lanes' tiles takes two lanes a tile, so a line may show there.
  const wide = 2 * lane + gap;
  const lined = wide >= LINE_MIN_WIDTH;
  const lineOf = (cell: Cell, w = lane) => {
    const line = w >= LINE_MIN_WIDTH && lines.get(cell.item.id);
    return line ? lineHeight * wraps(line, w) : 0;
  };
  const keyOf = (cell: Cell) =>
    cell.under ?? (days ? dayKey((cell.from ?? cell.item).createdAt) : "");
  const params = `${width} ${columns} ${heading} ${gap} ${lineHeight} ${square} ${even} ${label}`;
  const was =
    prev?.resume.params === params && (hold > 0 || !prev.resume.holds.size)
      ? prev.resume
      : undefined;
  let from = 0;
  if (was) {
    const both = Math.min(cells.length, was.cells.length);
    const same = (c: Cell, w: Cell) =>
      c.item === w.item &&
      c.under === w.under &&
      (!lined || lines.get(c.item.id) === was.lines.get(c.item.id));
    while (from < both && same(cells[from], was.cells[from])) from++;
    // Back to a cell the masonry can carry on before: one in a day's lanes, past as many as fit a
    // row, as fewer may come to share one, or a day's first that still starts a day.
    const resumable = (i: number) => {
      const at = was.marks[i];
      if (at?.lanes) return !days || i - at.start > columns;
      return !!at && (i === cells.length || keyOf(cells[i]) !== was.keys[i - 1]);
    };
    while (from > 0 && !resumable(from)) from--;
  }
  const mark = from ? was!.marks[from] : undefined;
  const holds = new Map(was?.holds);
  if (was && hold > 0) {
    const present = new Set(cells.map((c) => c.item.id));
    for (const id of holds.keys()) if (!present.has(id)) holds.delete(id);
    // Keep at most one held anchor per day so repeated arrivals above the viewport flow across
    // every column instead of each locking the previous arrival into column 0.
    const heldDays = new Set<string>();
    for (const c of cells) if (holds.has(c.item.id)) heldDays.add(keyOf(c));
    const index = new Map(was.cells.map((c, j) => [c.item.id, j]));
    for (let i = from; i < cells.length; i++) {
      const j = index.get(cells[i].item.id);
      if (j === undefined || cells[i - 1]?.item === was.cells[j - 1]?.item) continue;
      // Where the change was: just below the tile that came before, or above everything.
      const changed = j ? was.placed[j - 1].box.top : -1;
      const shape = was.marks[j]?.lanes ?? Array<number>(columns).fill(0);
      const day = keyOf(cells[i]);
      // A day boundary that already starts level in both layouts needs no hold.
      const startsDay = !was.marks[j]?.lanes && (i === 0 || keyOf(cells[i - 1]) !== day);
      if (!startsDay && changed < hold && !holds.has(cells[i].item.id) && !heldDays.has(day)) {
        holds.set(cells[i].item.id, shape);
        heldDays.add(day);
      }
    }
  }
  const keys = was ? was.keys.slice(0, from) : [];
  for (let i = from; i < cells.length; i++) keys.push(keyOf(cells[i]));
  // Where each cell's day ends.
  const ends: number[] = [];
  for (let i = cells.length - 1; i >= from; i--)
    ends[i] = keys[i + 1] === keys[i] && i + 1 < cells.length ? ends[i + 1] : i + 1;
  // Where a widened last row ended the cells, which a later page may add to.
  let widened = -1;
  const placed = was ? was.placed.slice(0, from) : [];
  const marks = was ? was.marks.slice(0, from) : [];
  const dayTops = was ? was.dayTops.slice(0, mark?.days ?? 0) : [];
  const heads = was ? was.heads.slice(0, dayTops.length) : [];
  let bottom = mark?.bottom ?? 0,
    shared = mark?.shared && { ...mark.shared },
    key = mark?.key,
    start = mark?.start ?? 0,
    lanes = mark?.lanes?.slice();
  const snap = (): Mark => ({
    bottom,
    shared: shared && { ...shared },
    key,
    start,
    lanes: lanes?.slice(),
    days: dayTops.length,
  });
  for (let i = from; i < cells.length; i++) {
    const cell = cells[i];
    if (!lanes || keys[i] !== key) {
      if (lanes) bottom = Math.max(...lanes);
      lanes = undefined;
      marks[i] = snap();
      key = keys[i];
      start = i;
      let end = i + 1;
      while (end < cells.length && keys[end] === key) end++;
      const at = cell.item.createdAt;
      // A day that fits one row shares it with the days after it, each keeping its heading.
      if (days && !cell.under && end - i <= columns) {
        if (!shared || shared.used + end - i > columns) shared = { top: bottom, used: 0, bottom };
        heads.push({
          top: shared.top,
          height: heading,
          at,
          left: shared.used * (lane + gap),
          width: (end - i) * (lane + gap) - gap,
        });
        dayTops.push([key, shared.top]);
        for (const c of cells.slice(i, end)) {
          const height = Math.round(lane / ratioOf(c));
          const top = shared.top + heading;
          placed.push({ cell: c, box: { ...across(shared.used), top, height } });
          shared.bottom = Math.max(shared.bottom, top + height + lineOf(c) + gap);
          shared.used++;
        }
        bottom = shared.bottom;
        i = end - 1;
        continue;
      }
      shared = undefined;
      const height = cell.under ? label : heading;
      if (height) {
        heads.push({ top: bottom, height, at, label: cell.under });
        dayTops.push([key, bottom]);
      }
      lanes = Array(columns).fill(bottom + height);
    } else marks[i] = snap();
    const row = cells.slice(i, ends[i]);
    if (
      !square &&
      !even &&
      row.length * 2 === columns &&
      Math.max(...lanes!) - Math.min(...lanes!) <= gap &&
      !row.some((c) => holds.has(c.item.id))
    ) {
      // Its tiles are placed at once, keeping no marks: a later layout carries on from before them.
      const top = Math.max(...lanes!);
      row.forEach((c, k) => {
        const height = Math.round(wide / ratioOf(c));
        placed.push({ cell: c, box: { left: 2 * k * (lane + gap), top, width: wide, height } });
        lanes![2 * k] = lanes![2 * k + 1] = top + height + lineOf(c, wide) + gap;
      });
      i = widened = ends[i];
      i--;
      continue;
    }
    const shape = holds.get(cell.item.id);
    if (shape) {
      const by = Math.max(...lanes!.map((t, l) => t - shape[l]));
      lanes = shape.map((t) => t + by);
    }
    // Lanes within a gap of the shortest count as level, so a few pixels' difference doesn't
    // send a tile under the shorter lanes and leave a hole at the left.
    const shortest = Math.min(...lanes!);
    const at = lanes!.findIndex((t) => t <= shortest + gap);
    const height = Math.round(lane / ratioOf(cell));
    placed.push({ cell, box: { ...across(at), top: lanes![at], height } });
    lanes![at] += height + lineOf(cell) + gap;
  }
  if (lanes && widened < cells.length) marks[cells.length] = snap();
  if (lanes) bottom = Math.max(...lanes);
  const height = placed.length ? bottom - gap : 0;
  // Bands above where this layout carried on hold only kept tiles, so they keep their rows.
  const kept = Math.floor(
    (mark ? (mark.lanes ? Math.min(...mark.lanes) : (mark.shared?.top ?? mark.bottom)) : 0) / BAND,
  );
  const fresh = new Set<Row>();
  const rows: Row[] = Array.from({ length: Math.ceil(height / BAND) }, (_, i) => {
    const h = Math.min(BAND, height - i * BAND);
    const old = i < kept ? prev?.rows[i] : undefined;
    if (old?.height === h) return old;
    const row: Row = { top: i * BAND, height: h, tiles: [], headings: [] };
    fresh.add(row);
    return row;
  });
  const band = (top: number) => rows[Math.min(rows.length - 1, Math.floor(top / BAND))];
  for (const p of placed) {
    const row = band(p.box.top);
    if (fresh.has(row))
      row.tiles.push({ cell: p.cell, box: { ...p.box, top: p.box.top - row.top } });
  }
  for (const h of heads) {
    const row = band(h.top);
    if (fresh.has(row)) row.headings.push({ ...h, top: h.top - row.top });
  }
  return {
    rows,
    height,
    tops: new Map(placed.map((p) => [p.cell.item.id, p.box.top])),
    days: new Map(dayTops.filter(([key]) => key !== cells.at(-1)?.under)),
    resume: { params, cells, lines, keys, placed, heads, dayTops, marks, holds },
  };
}
