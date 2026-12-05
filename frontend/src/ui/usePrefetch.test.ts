import { expect, test } from "vitest";

import { retained, savingData } from "./usePrefetch.ts";

test("prefetching keeps the wanted images in order, then the most recent others, up to the cap", () => {
  expect(retained([], ["a", "b", "a", "c"], 2)).toStrictEqual(["a", "b"]);
  expect(retained(["a", "b", "c"], ["c", "d"], 4)).toStrictEqual(["c", "d", "a", "b"]);
  expect(retained(["a", "b", "c"], [], 2)).toStrictEqual(["a", "b"]);
});

test("videos load ahead unless the connection saves data or is 2G", () => {
  expect(savingData(undefined)).toBe(false);
  expect(savingData({ effectiveType: "4g" })).toBe(false);
  expect(savingData({ effectiveType: "4g", saveData: true })).toBe(true);
  expect(savingData({ effectiveType: "slow-2g" })).toBe(true);
  expect(savingData({ effectiveType: "2g" })).toBe(true);
});
