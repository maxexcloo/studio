import { expect, test } from "vitest";

import { TICKS, ticksOf } from "./scrubber-ticks.ts";

const starts = (days: { items: number }[]) => {
  const total = days.reduce((n, d) => n + d.items, 0);
  let n = 0;
  return days.map((d) => (n += d.items) / total - d.items / total);
};

test("A few days each have a mark, and years of them share as many as fit", () => {
  const few = [{ items: 98 }, { items: 1 }, { items: 1 }];
  expect(ticksOf(few, starts(few))).toHaveLength(3);
  const many = Array.from({ length: 2000 }, (_, i) => ({ items: i === 1000 ? 9 : 1 }));
  const ticks = ticksOf(many, starts(many));
  expect(ticks.length).toBeLessThanOrEqual(TICKS);
  expect(ticks.length).toBeGreaterThan(TICKS / 2);
  expect(Math.max(...ticks.map((t) => t.items))).toBe(9);
});
