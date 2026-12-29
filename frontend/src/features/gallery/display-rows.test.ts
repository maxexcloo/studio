import { expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
const { displayRows } = await import("./display-rows");

const rows = (kind: Parameters<typeof displayRows>[0], save = () => {}, choose = () => {}) =>
  displayRows(kind, { layout: "masonry", upscales: false }, {}, choose, save);

test.each([
  ["image", ["Actions", "Badges", "Captions", "Compact Days", "Differences", "Upscales as Items"]],
  ["video", ["Actions", "Badges", "Captions", "Compact Days", "Differences"]],
  ["audio", ["Actions", "Badges", "Compact Days", "Differences"]],
  ["discards", ["Actions", "Badges", "Captions"]],
] as const)("View in %s is Layout, then one Show section A–Z", (kind, shown) => {
  const all = rows(kind);
  expect(all.map((r) => r.label)).toEqual(["Default", "Feed", "Grid", ...shown]);
  expect(all.flatMap((r) => (r.section ? [[r.section, r.label]] : []))).toEqual([
    ["Layout", "Default"],
    ["Show", "Actions"],
  ]);
  expect(all.some((r) => r.divider)).toBe(false);
});

test("Compact Days saves to the account, and Upscales as Items to the gallery", () => {
  const save = vi.fn(),
    choose = vi.fn();
  const press = (label: string) =>
    rows("image", save, choose).find((r) => r.label === label)!.onSelect!();
  press("Compact Days");
  expect(save).toHaveBeenCalledExactlyOnceWith({ compactDays: true });
  press("Upscales as Items");
  expect(choose).toHaveBeenCalledExactlyOnceWith({ upscales: true });
});
