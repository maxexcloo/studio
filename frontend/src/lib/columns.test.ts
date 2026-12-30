import { expect, test, vi } from "vitest";

const screen = vi.hoisted(() => ({
  desktop: true,
  sideways: false,
  wide: true,
}));
vi.mock("./viewport", () => ({
  desktop: () => screen.desktop,
  sideways: () => screen.sideways,
  wide: () => screen.wide,
}));
// Test files share modules, so one may have loaded these with the real screen.
vi.resetModules();
const { columnRange, columnsOn, withColumns } = await import("./columns");

const on = (desktop: boolean, sideways = false, wide = desktop) =>
  Object.assign(screen, { desktop, sideways, wide });

test("each device keeps its own columns and range", () => {
  on(false);
  expect(columnRange()).toEqual([1, 4]);
  expect(columnsOn([2, 5, 6])).toBe(2);
  expect(withColumns([2, 5, 6], 9)).toEqual([4, 5, 6]);
  on(true);
  expect(columnRange()).toEqual([2, 8]);
  expect(columnsOn([2, 5, 6])).toBe(5);
  expect(withColumns([2, 5, 6], 1)).toEqual([2, 2, 6]);
  on(false, true);
  expect(columnRange()).toEqual([2, 6]);
  expect(columnsOn([2, 5, 6])).toBe(6);
  expect(withColumns([2, 5], 3)).toEqual([2, 5, 3]);
});

test("unset columns take the device's default", () => {
  on(true);
  expect(columnsOn([2])).toBe(5);
  // A dialog is narrower than the screen, until zoomed there too.
  expect(columnsOn([2], true)).toBe(3);
  expect(columnsOn([2, 6], true)).toBe(6);
  on(true, false, false);
  expect(columnsOn([2])).toBe(3);
  expect(columnsOn([2, 5])).toBe(5);
  on(false, true);
  expect(columnsOn([2, 5])).toBe(4);
  // A sideways zoom saved before any desktop one leaves the desktop's unset.
  expect(columnsOn(JSON.parse(JSON.stringify(withColumns([2], 3))))).toBe(3);
  on(true);
  expect(columnsOn(JSON.parse(JSON.stringify([2, undefined, 3])))).toBe(5);
});
