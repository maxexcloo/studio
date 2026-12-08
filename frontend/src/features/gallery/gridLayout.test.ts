import { expect, test } from "vitest";

import { layOut } from "./gridLayout";

test("a row goes back to the left when the lanes differ by less than a gap", () => {
  // Two taller tiles then three shorter ones: the lanes end 7 px apart, within the 8 px gap.
  const shape = (height: number) => ({ width: 100, height, day: "", key: `m${height}` });
  const entries = [369, 369, 362, 362, 362, 362, 362].map(shape);
  const { tiles } = layOut(entries, 5, 100, 8);
  expect(tiles.slice(5).map((tile) => tile.left)).toEqual([0, 108]);
});
