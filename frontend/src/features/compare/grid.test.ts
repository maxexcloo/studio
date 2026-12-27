import { expect, test } from "vitest";

import type { CompareComparison } from "../../api/types.gen.ts";
import { fit } from "./grid.ts";
import { distinct, strengthOf } from "./sides.ts";

test("The grid takes the columns that show its cells largest, and scrolls once they would be too small", () => {
  // Two square sides sit side by side on a wide screen and stack on a tall one.
  expect(fit(2, 1600, 800, 1, 8, 32)).toEqual({ columns: 2, width: 768 });
  expect(fit(2, 390, 640, 1, 8, 32)).toEqual({ columns: 1, width: 284 });
  expect(fit(7, 1600, 800, 1, 8, 32).columns).toBe(4);
  // Seven would be under the least width on a phone, so two columns scroll.
  expect(fit(7, 390, 640, 1, 8, 32)).toEqual({ columns: 2, width: 191 });
});

test("Labels drop the parts they all share", () => {
  expect(distinct(["Krea 2 Turbo · Fast · 8 Steps", "Z-Image Turbo · Fast · 4 Steps"])).toEqual([
    "Krea 2 Turbo · 8 Steps",
    "Z-Image Turbo · 4 Steps",
  ]);
  expect(distinct(["Plain", "Plain"])).toEqual(["Plain", "Plain"]);
});

test("Only a side whose one LoRA ran at several strengths has a strength to save", () => {
  const made = (...labels: string[]) =>
    ({
      variants: labels.map((label, i) => ({ label, media: [{ id: i + 1 }] })),
    }) as unknown as CompareComparison;
  expect(strengthOf(made("ink -0.5", "ink 0.8"), 1)).toEqual({ name: "ink", strength: -0.5 });
  expect(strengthOf(made("Without", "ink 0.8"), 2)).toBeUndefined();
  expect(strengthOf(made("ink 0", "ink 0.8"), 1)).toBeUndefined();
  expect(strengthOf(made("ink 0.4 + film 1", "ink 0.8 + film 1"), 1)).toBeUndefined();
});
