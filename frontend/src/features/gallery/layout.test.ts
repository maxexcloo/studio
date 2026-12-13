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
  const plain = layout(cells, 1000, 200, 40);
  const compact = layout(cells, 1000, 200, 40, new Map(), true);
  const headings = compact.rows.flatMap((r) => r.headings);
  expect(headings).toHaveLength(3);
  expect(new Set(headings.map((h) => h.top)).size).toBe(1);
  expect(compact.height).toBeLessThan(plain.height);
});
