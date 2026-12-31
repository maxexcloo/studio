import { expect, test, vi } from "vitest";

import type { TileShow } from "../../../ui/media/tile-view";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
const { displayRows } = await import("./display-rows");
const { showRows } = await import("../../../ui/media/tile-view");

const rows = (
  kind: Parameters<typeof displayRows>[0] | "audio",
  save = () => {},
  choose = () => {},
) =>
  displayRows(
    kind === "audio" ? "video" : kind,
    { layout: "masonry", output: kind === "audio" ? kind : "", upscales: false },
    {},
    choose,
    save,
  );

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

test("on a touch screen, rows with choices sit above the checkboxes", () => {
  const show = { actions: "always", badges: "always", captions: "always", differences: "never" };
  const veil = (label: string) => ({ label, items: [{ label: "Show" }] });
  const all = showRows(show as TileShow, () => {}, undefined, [veil("Spoilers"), veil("NSFW")]);
  expect(all.map((r) => r.label)).toEqual(["NSFW", "Spoilers", "Actions", "Badges", "Captions"]);
  expect(all.map((r) => r.section)).toEqual(["Show", ...Array(4).fill(undefined)]);
});
