import { describe, expect, it } from "vitest";

import { deal } from "./deal";

const tiles = (heights: Record<string, number>) =>
  Object.entries(heights).map(([key, height]) => ({ key, height }));
const lanes = (d: { lanes: ReadonlyMap<string, number> }) => Object.fromEntries(d.lanes);

describe("deal", () => {
  const before = deal(tiles({ a: 100, b: 100, c: 100, d: 100 }), 2, 10);

  it("keeps every tile in its lane when one changes height", () => {
    const after = deal(tiles({ a: 300, b: 100, c: 100, d: 100 }), 2, 10, before);
    expect(lanes(after)).toEqual(lanes(before));
    expect(before.tops).toEqual([0, 0, 110, 110]);
    // Only c, beneath a, moves.
    expect(after.tops).toEqual([0, 0, 310, 110]);
  });

  it("keeps lanes as a page joins and as a tile is taken out", () => {
    const after = deal(tiles({ b: 100, c: 100, d: 100, e: 100 }), 2, 10, before);
    expect(lanes(after)).toEqual({ b: 1, c: 0, d: 1, e: 0 });
  });

  it("deals afresh for another order or number of columns", () => {
    const fresh = deal(tiles({ c: 300, a: 100, b: 100 }), 2, 10, before);
    expect(lanes(fresh)).toEqual({ c: 0, a: 1, b: 1 });
    expect(lanes(deal(tiles({ a: 1, b: 1, c: 1, d: 1 }), 4, 10, before))).toEqual({
      a: 0,
      b: 1,
      c: 2,
      d: 3,
    });
  });
});
