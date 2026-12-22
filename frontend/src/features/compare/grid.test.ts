import { expect, test } from "vitest";

import { fit } from "./grid.ts";
import { distinct } from "./sides.ts";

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
