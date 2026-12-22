import { expect, test } from "vitest";

import type { StoreMedia } from "../../api/types.gen";
import { type Cell, layout } from "./layout";

const day = (d: number, n: number): Cell[] =>
  Array.from({ length: n }, (_, i) => ({
    type: "media" as const,
    item: {
      id: d * 100 + i,
      createdAt: new Date(2026, 0, 20 - d, 12).getTime() - i,
      width: 4,
      height: 3,
    } as StoreMedia,
  }));

test("compact days share a row and keep their headings", () => {
  const cells = [...day(0, 1), ...day(1, 2), ...day(2, 1)];
  const plain = layout(cells, 1000, 5, 40);
  const compact = layout(cells, 1000, 5, 40, new Map(), true);
  const headings = compact.rows.flatMap((r) => r.headings);
  expect(headings).toHaveLength(3);
  expect(new Set(headings.map((h) => h.top)).size).toBe(1);
  expect(compact.height).toBeLessThan(plain.height);
});

test("a day's last row of half the lanes' tiles fills the width", () => {
  const two = layout([...day(0, 1), ...day(1, 3)], 1000, 2, 40);
  expect(two.rows.flatMap((r) => r.tiles.map((t) => t.box.width))).toEqual([1000, 497, 497, 1000]);
  const four = layout(day(0, 6), 1000, 4, 40);
  expect(four.rows.flatMap((r) => r.tiles.map((t) => t.box.width)).slice(4)).toEqual([497, 497]);
});

test("a layout carried on from the last matches one made whole", () => {
  const sizes = [1, 3, 40, 2, 7, 1, 60, 5, 1, 1, 30];
  const items = sizes.flatMap((n, d) =>
    day(d, n).map((c, i) => ({ ...c.item, width: 2 + ((i * 7) % 5), height: 3 })),
  );
  const whole = (r: ReturnType<typeof layout>) => ({ ...r, resume: undefined });
  // A longer line wraps to a second row.
  const wraps = (line: string) => (line.length > 6 ? 2 : 1);
  for (const [heading, compact, columns] of [
    [0, false, 5],
    [40, false, 5],
    [40, true, 5],
    [40, false, 2],
    [40, false, 4],
  ] as const) {
    let prev: ReturnType<typeof layout> | undefined;
    for (let n = 13; n < items.length + 13; n += 13) {
      // Each page brings new cells, and the cells before it gain lines.
      const cells = items.slice(0, n).map((item) => ({ type: "media" as const, item }));
      const lines = new Map(
        cells.slice(0, -13).map((c, i) => [c.item.id, i % 3 ? "Seed 1" : "Model Kromoss"]),
      );
      const next = layout(cells, 1000, columns, heading, lines, compact, prev, wraps);
      expect(whole(next)).toEqual(
        whole(layout(cells, 1000, columns, heading, lines, compact, undefined, wraps)),
      );
      // From the third page on, the first page's lines stay as they were.
      if (prev && prev.rows.length > 2 && n > 26) expect(next.rows[0]).toBe(prev.rows[0]);
      prev = next;
    }
    // An item changed mid-way lays out again from there.
    const cells = items.map((item, i) => ({
      type: "media" as const,
      item: i === 70 ? { ...item, width: 9 } : item,
    }));
    expect(whole(layout(cells, 1000, columns, heading, new Map(), compact, prev))).toEqual(
      whole(layout(cells, 1000, columns, heading, new Map(), compact)),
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
  const arrived = layout(cells, 1000, 5, 40, new Map(), false, before, undefined, 2000);
  expect(shift(before, arrived, later).size).toBe(1);
  const removed = layout(cells.slice(2), 1000, 5, 40, new Map(), false, arrived, undefined, 2000);
  expect(shift(before, removed, later.slice(1)).size).toBe(1);
  // At the top of the view, the tiles lay out afresh.
  expect(layout(cells, 1000, 5, 40, new Map(), false, before).tops).toEqual(
    layout(cells, 1000, 5, 40).tops,
  );
  // Repeated arrivals above the view fill every column instead of stacking single-column in lane 0.
  let stacked = layout(cells.slice(4), 1000, 4, 40);
  for (let start = 3; start >= 0; start--) {
    stacked = layout(cells.slice(start), 1000, 4, 40, new Map(), false, stacked, undefined, 2000);
  }
  const arrivals = stacked.rows
    .flatMap((r) => r.tiles)
    .filter((t) => cells.slice(0, 4).some((c) => c.item.id === t.cell.item.id));
  expect(new Set(arrivals.map((t) => t.box.left)).size).toBe(4);
});

test("the gap and a line's height follow the metrics given", () => {
  const at = (gap: number) =>
    layout(day(0, 2), 1000, 2, 0, new Map(), false, undefined, undefined, 0, { gap, line: 18 });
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
  const square = layout(cells, 390, 4, 28, new Map(), false, undefined, undefined, 0, {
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
    layout(cells.slice(0, n), 390, 3, 28, new Map(), true, prev, undefined, 0, metrics);
  const whole = (r: ReturnType<typeof layout>) => ({ ...r, resume: undefined });
  expect(whole(at(cells.length, at(10)))).toEqual(whole(at(cells.length)));
});

test("wide tiles take two lanes without holes, in order, and carry on as one made whole", () => {
  // Runs of four of a shape over several days: 16:9, 4:3, 2:3 and square.
  const shapes = [
    [16, 9],
    [4, 3],
    [2, 3],
    [1, 1],
    [16, 9],
  ];
  const cells = [...day(0, 23), ...day(1, 2), ...day(2, 31)].map((c, i) => ({
    ...c,
    item: { ...c.item, width: shapes[(i >> 2) % 5]![0]!, height: shapes[(i >> 2) % 5]![1]! },
  }));
  const metrics = { gap: 6, line: 18, wideTiles: true };
  const at = (n: number, columns: number, prev?: ReturnType<typeof layout>) =>
    layout(cells.slice(0, n), 1000, columns, 40, new Map(), false, prev, undefined, 0, metrics);
  const whole = (r: ReturnType<typeof layout>) => ({ ...r, resume: undefined });
  // Off, and at two columns, the masonry is as it was.
  const off = { gap: 6, line: 18 };
  expect(whole(layout(cells, 1000, 4, 40, new Map(), false, undefined, undefined, 0, off))).toEqual(
    whole(layout(cells, 1000, 4, 40)),
  );
  expect(whole(at(cells.length, 2))).toEqual(whole(layout(cells, 1000, 2, 40)));
  for (const columns of [3, 4, 5]) {
    const made = at(cells.length, columns);
    const { placed } = made.resume;
    expect(placed.map((p) => p.cell)).toEqual(cells);
    const lane = (1000 - 6 * (columns - 1)) / columns;
    const spans = placed.filter((p) => p.box.width > lane + 1);
    expect(spans.length).toBeGreaterThan(3);
    // Only wide tiles span (but for a day's widened last row), each over whole lanes.
    for (const p of spans) {
      const lanes = p.box.left / (lane + 6);
      expect(lanes).toBeCloseTo(Math.round(lanes));
    }
    expect(spans.filter((p) => p.cell.item.width !== 16).length).toBeLessThanOrEqual(3);
    // No tile overlaps another, and none sits more than a gap's slack under the one above it.
    for (const p of placed) {
      const above = placed.filter(
        (q) =>
          q !== p &&
          q.box.left < p.box.left + p.box.width - 1 &&
          p.box.left < q.box.left + q.box.width - 1 &&
          q.box.top < p.box.top,
      );
      for (const q of above) expect(q.box.top + q.box.height).toBeLessThanOrEqual(p.box.top - 6);
      const floor = Math.max(40, ...above.map((q) => q.box.top + q.box.height + 6));
      // A day's first row sits under its heading.
      if (above.some((q) => q.cell.item.createdAt - p.cell.item.createdAt < 1000))
        expect(p.box.top - floor).toBeLessThanOrEqual(6);
    }
    let prev: ReturnType<typeof layout> | undefined;
    for (let n = 9; n < cells.length + 9; n += 9) {
      prev = at(Math.min(n, cells.length), columns, prev);
      expect(whole(prev)).toEqual(whole(at(Math.min(n, cells.length), columns)));
    }
  }
});
