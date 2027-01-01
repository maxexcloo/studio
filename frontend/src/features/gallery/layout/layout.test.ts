import { expect, test } from "vitest";

import type { StoreMedia } from "../../../api/types.gen";
import { type Cell, dayAt, layout, rowsAhead } from "./layout";

const day = (d: number, n: number): Cell[] =>
  Array.from({ length: n }, (_, i) => ({
    item: {
      id: d * 100 + i,
      createdAt: new Date(2026, 0, 20 - d, 12).getTime() - i,
      width: 4,
      height: 3,
    } as StoreMedia,
  }));

test("days that fit share a row and keep their headings", () => {
  const cells = [...day(0, 1), ...day(1, 2), ...day(2, 1)];
  const made = layout(cells, 1000, 5, 40);
  const headings = made.rows.flatMap((r) => r.headings);
  expect(headings).toHaveLength(3);
  expect(new Set(headings.map((h) => h.top)).size).toBe(1);
  // One that doesn't fit what is left starts a row of its own.
  const wider = layout([...day(0, 1), ...day(1, 5)], 1000, 5, 40).rows.flatMap((r) => r.headings);
  expect(new Set(wider.map((h) => h.top)).size).toBe(2);
});

test("a day's last row of half the lanes' tiles fills the width", () => {
  const two = layout([...day(0, 3), ...day(1, 3)], 1000, 2, 40);
  expect(two.rows.flatMap((r) => r.tiles.map((t) => t.box.width))).toEqual([
    497, 497, 1000, 497, 497, 1000,
  ]);
  const four = layout(day(0, 6), 1000, 4, 40);
  expect(four.rows.flatMap((r) => r.tiles.map((t) => t.box.width)).slice(4)).toEqual([497, 497]);
});

test("a day that outgrows its shared row above the view moves the days below only as one", () => {
  const shaped = (cells: Cell[]) =>
    cells.map((c, i) => ({ ...c, item: { ...c.item, height: 2 + (i % 5) } }));
  const below = shaped(day(2, 40)),
    today = day(0, 6),
    yesterday = day(1, 2);
  const before = layout([...today.slice(3), ...yesterday, ...below], 1000, 5, 40);
  expect(new Set(before.rows.flatMap((r) => r.headings.map((h) => h.top))).size).toBe(2);
  const all = [...today, ...yesterday, ...below];
  const after = layout(all, 1000, 5, 40, new Map(), before, undefined, 2000);
  const moved = below.map((c) => after.tops.get(c.item.id)! - before.tops.get(c.item.id)!);
  expect(new Set(moved).size).toBe(1);
  expect(moved[0]).toBeGreaterThan(0);
});

test("a layout carried on from the last matches one made whole", () => {
  const sizes = [1, 3, 40, 2, 7, 1, 60, 5, 1, 1, 30];
  const items = sizes.flatMap((n, d) =>
    day(d, n).map((c, i) => ({ ...c.item, width: 2 + ((i * 7) % 5), height: 3 })),
  );
  const whole = (r: ReturnType<typeof layout>) => ({ ...r, resume: undefined });
  // A longer line wraps to a second row.
  const wraps = (line: string) => (line.length > 6 ? 2 : 1);
  for (const [heading, columns] of [
    [0, 5],
    [40, 5],
    [40, 2],
    [40, 4],
  ] as const) {
    let prev: ReturnType<typeof layout> | undefined;
    for (let n = 13; n < items.length + 13; n += 13) {
      // Each page brings new cells, and the cells before it gain lines.
      const cells = items.slice(0, n).map((item) => ({ item }));
      const lines = new Map(
        cells.slice(0, -13).map((c, i) => [c.item.id, i % 3 ? "Seed 1" : "Model Kromoss"]),
      );
      const next = layout(cells, 1000, columns, heading, lines, prev, wraps);
      expect(whole(next)).toEqual(
        whole(layout(cells, 1000, columns, heading, lines, undefined, wraps)),
      );
      // From the third page on, the first page's lines stay as they were.
      if (prev && prev.rows.length > 2 && n > 26) expect(next.rows[0]).toBe(prev.rows[0]);
      prev = next;
    }
    // An item changed mid-way lays out again from there.
    const cells = items.map((item, i) => ({
      item: i === 70 ? { ...item, width: 9 } : item,
    }));
    expect(whole(layout(cells, 1000, columns, heading, new Map(), prev))).toEqual(
      whole(layout(cells, 1000, columns, heading, new Map())),
    );
  }
});

test("a change above the view moves the tiles after it only as one", () => {
  // Varied shapes, so a fresh layout would send later tiles to other lanes.
  const cells = day(0, 40).map((c, i) => ({ ...c, item: { ...c.item, height: 2 + (i % 5) } }));
  const shift = (a: ReturnType<typeof layout>, b: ReturnType<typeof layout>, ids: number[]) =>
    new Set(ids.map((id) => b.tops.get(id)! - a.tops.get(id)!));
  const before = layout(cells.slice(1), 1000, 5, 40);
  const later = cells.slice(1).map((c) => c.item.id);
  // An arrival at the top, then the first tile removed.
  const arrived = layout(cells, 1000, 5, 40, new Map(), before, undefined, 2000);
  expect(shift(before, arrived, later).size).toBe(1);
  const removed = layout(cells.slice(2), 1000, 5, 40, new Map(), arrived, undefined, 2000);
  expect(shift(before, removed, later.slice(1)).size).toBe(1);
  // At the top of the view, the tiles lay out afresh.
  expect(layout(cells, 1000, 5, 40, new Map(), before).tops).toEqual(
    layout(cells, 1000, 5, 40).tops,
  );
  // Repeated arrivals above the view fill every column instead of stacking single-column in lane 0.
  let stacked = layout(cells.slice(4), 1000, 4, 40);
  for (let start = 3; start >= 0; start--) {
    stacked = layout(cells.slice(start), 1000, 4, 40, new Map(), stacked, undefined, 2000);
  }
  const arrivals = stacked.rows
    .flatMap((r) => r.tiles)
    .filter((t) => cells.slice(0, 4).some((c) => c.item.id === t.cell.item.id));
  expect(new Set(arrivals.map((t) => t.box.left)).size).toBe(4);
});

test("the gap and a line's height follow the metrics given", () => {
  const at = (gap: number) =>
    layout(day(0, 2), 1000, 2, 0, new Map(), undefined, undefined, 0, { gap, line: 18 });
  const second = (l: ReturnType<typeof layout>) => l.rows[0]!.tiles[1]!.box;
  expect(second(at(4))).toMatchObject({ left: 502, width: 498 });
  expect(second(at(8))).toMatchObject({ left: 504, width: 496 });
});

test("a square layout tiles even squares edge to edge on whole pixels", () => {
  // Odd shapes and a day of half the lanes' tiles, which a masonry would widen.
  const cells = [...day(0, 5), ...day(1, 2)].map((c, i) => ({
    ...c,
    item: { ...c.item, width: 1 + (i % 3), height: 2 },
  }));
  const square = layout(cells, 390, 4, 28, new Map(), undefined, undefined, 0, {
    gap: 6,
    line: 18,
    square: true,
  });
  const boxes = square.rows.flatMap((r) => r.tiles.map((t) => t.box));
  expect(new Set(boxes.map((b) => b.height))).toEqual(new Set([98]));
  // Each row starts at the left edge, each tile where the last ended, and the last ends at the right.
  const rows = Map.groupBy(boxes, (b) => b.top);
  for (const row of rows.values()) {
    expect(row[0]!.left).toBe(0);
    for (let i = 1; i < row.length; i++)
      expect(row[i]!.left).toBe(row[i - 1]!.left + row[i - 1]!.width);
  }
  expect([...rows.values()][0]!.map((b) => b.left + b.width).at(-1)).toBe(390);
  // A day's rows follow on without a gap.
  expect([...rows.keys()]).toEqual([28, 126, 252]);
});

test("a square layout carried on from the last matches one made whole", () => {
  const cells = [...day(0, 9), ...day(1, 3), ...day(2, 11)];
  const metrics = { gap: 4, line: 18, square: true };
  const at = (n: number, prev?: ReturnType<typeof layout>) =>
    layout(cells.slice(0, n), 390, 3, 28, new Map(), prev, undefined, 0, metrics);
  const whole = (r: ReturnType<typeof layout>) => ({ ...r, resume: undefined });
  expect(whole(at(cells.length, at(10)))).toEqual(whole(at(cells.length)));
});

test("releasing holds after odd arrivals above the view closes the seam gap cleanly", () => {
  const cells = day(0, 12);
  const before = layout(cells.slice(3), 390, 2, 28);
  // Three items arrive above a 2-column viewport: the seam holds old tiles in place while scrolled down.
  const held = layout(cells, 390, 2, 28, new Map(), before, undefined, 600);
  expect(held.resume.holds.size).toBe(1);
  const oldFirst = cells[3]!.item.id;
  const arrivedThird = cells[2]!.item.id;
  // While held, the old first tile sits below the 3rd arrived tile in lane 0, leaving lane 1 open beside it.
  expect(held.tops.get(oldFirst)!).toBeGreaterThan(held.tops.get(arrivedThird)!);
  // Releasing holds (hold = 0, as when scrolling back up to the seam or top) closes the gap completely.
  const released = layout(cells, 390, 2, 28, new Map(), held, undefined, 0);
  expect(released.resume.holds.size).toBe(0);
  expect(released.tops.get(oldFirst)).toBe(released.tops.get(arrivedThird));
  expect(released.tops).toEqual(layout(cells, 390, 2, 28).tops);
});

test("arrivals in a newer day create no hold on the day below", () => {
  const older = day(1, 6);
  const newer = day(0, 3);
  const before = layout(older, 390, 2, 28);
  const after = layout([...newer, ...older], 390, 2, 28, new Map(), before, undefined, 400);
  expect(after.resume.holds.size).toBe(0);
});

test("a search's close matches list last under its own heading, whatever its days", () => {
  const cells = [...day(0, 2), ...day(3, 3).map((c) => ({ ...c, under: "Close Matches" }))];
  const made = layout(cells, 1000, 5, 40);
  expect(made.rows.flatMap((r) => r.headings.map((h) => h.label)).at(-1)).toBe("Close Matches");
  // The scrubber knows only days.
  expect(made.days.size).toBe(1);
  // A sort that isn't by date has no day headings.
  const metrics = { gap: 6, line: 18, label: 28 };
  const plain = layout(cells, 1000, 5, 0, new Map(), undefined, undefined, 0, metrics);
  expect(plain.rows.flatMap((r) => r.headings.map((h) => h.label))).toEqual(["Close Matches"]);
});

test("a page not shown yet draws its first screen and what lies around where it was left", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ top: i * 800, height: 800 }));
  expect(rowsAhead(rows, 844, 0)).toEqual([0, 1]);
  expect(rowsAhead(rows, 844, 4000)).toEqual([0, 1, 4, 5, 6]);
  // Shortened since, it scrolls to its end.
  expect(rowsAhead(rows.slice(0, 5), 844, 9000)).toEqual([0, 1, 3, 4]);
  expect(rowsAhead([], 844, 500)).toEqual([]);
});

test("the days that share a row follow on from one another down its height", () => {
  const days = new Map([
    ["a", 0],
    ["b", 0],
    ["c", 200],
  ]);
  const at = (y: number) => dayAt({ days, height: 600 }, y);
  expect([0, 50, 100, 150, 200, 400, 600].map(at)).toEqual([
    { day: "a", f: 0 },
    { day: "a", f: 0.5 },
    { day: "b", f: 0 },
    { day: "b", f: 0.5 },
    { day: "c", f: 0 },
    { day: "c", f: 0.5 },
    { day: "c", f: 1 },
  ]);
  expect(dayAt({ days: new Map(), height: 0 }, 0)).toBeUndefined();
});
