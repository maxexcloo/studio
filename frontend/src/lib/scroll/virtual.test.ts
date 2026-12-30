import { expect, test, vi } from "vitest";

// It reads the window's scroll as it loads, which these don't need.
vi.mock("./document-scroll", () => ({ offsetOf: () => 0 }));
const { rowsInView } = await import("./virtual.ts");

// Twenty rows of 100, 50 down the scroller.
const starts = Array.from({ length: 21 }, (_, i) => 50 + i * 100);

test("draws the rows in view and three past each edge, within the list", () => {
  expect(rowsInView(starts, 0, 300)).toEqual({ first: 0, last: 5 });
  expect(rowsInView(starts, 1000, 300)).toEqual({ first: 6, last: 15 });
  expect(rowsInView(starts, 5000, 300)).toEqual({ first: 16, last: 19 });
  expect(rowsInView([0, 40], 0, 300)).toEqual({ first: 0, last: 0 });
});

test("draws nothing for an empty list or a view without height", () => {
  expect(rowsInView([50], 0, 300)).toBeUndefined();
  expect(rowsInView(starts, 0, 0)).toBeUndefined();
});
