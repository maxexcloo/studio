import { expect, test } from "vitest";

import { type CellProps, sameCell } from "./GridCell";

const cell = (state: unknown[]): CellProps => ({
  eager: true,
  entry: { key: "m1" } as CellProps["entry"],
  height: 100,
  left: 0,
  onArrow: () => {},
  renderTile: () => null,
  state,
  top: 0,
  width: 100,
});

test("a placed tile renders again only when its own state changes", () => {
  const before = cell([false, false, undefined]);
  expect(sameCell(before, { ...before, state: [false, false, undefined] })).toBe(true);
  expect(sameCell(before, { ...before, state: [true, false, undefined] })).toBe(false);
  expect(sameCell(before, { ...before, top: 20 })).toBe(false);
  expect(sameCell(before, { ...before, entry: { ...before.entry } })).toBe(true);
  expect(sameCell(before, { ...before, entry: { ...before.entry, item: {} } as never })).toBe(
    false,
  );
  expect(sameCell(before, { ...before, line: "Seed 2" })).toBe(false);
});
