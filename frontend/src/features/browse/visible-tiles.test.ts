import { expect, test } from "vitest";

import { BAND, visibleTiles, type PlacedTile } from "./visible-tiles.ts";

const items = ["a", "b", "c", "d"];
/** The four items in one lane, each at the top given. */
function bandsAt(tops: number[]) {
  const bands: PlacedTile<string>[][] = [];
  for (const [at, top] of tops.entries())
    (bands[Math.floor(top / BAND)] ??= []).push({
      at,
      height: 100,
      item: items[at]!,
      key: items[at]!,
      left: 0,
      top,
      width: 100,
    });
  return bands;
}

test("Tiles list flat, in the list's order, from the bands in view alone", () => {
  const bands = bandsAt([0, 500, 100, 900]);
  expect(visibleTiles(bands, [0, 1]).map((t) => t.key)).toEqual(["a", "b", "c"]);
  expect(visibleTiles(bands, [7])).toEqual([]);
});

test("A tile a shape moves into another band stays one tile, and those it leaves alone keep their objects", () => {
  const before = visibleTiles(bandsAt([0, 100, 390, 900]), [0, 1, 2]);
  const after = visibleTiles(bandsAt([0, 100, 410, 900]), [0, 1, 2], before);
  expect(after.map((t) => t.key)).toEqual(["a", "b", "c", "d"]);
  expect(after.map((t, i) => t === before[i])).toEqual([true, true, false, true]);
  expect(after[2]!.top).toBe(410);
});
