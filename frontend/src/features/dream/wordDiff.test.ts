import { expect, test } from "vitest";

import { wordDiff } from "./wordDiff.ts";

test("a brief edit's diff marks only the words removed and added", () => {
  expect(wordDiff("film grain, cold light", "film grain, warm dusk light")).toStrictEqual([
    { text: "film grain, " },
    { text: "cold ", change: "removed" },
    { text: "warm dusk ", change: "added" },
    { text: "light" },
  ]);
  expect(wordDiff("", "seabirds")).toStrictEqual([{ text: "seabirds", change: "added" }]);
  expect(wordDiff("gulls", "")).toStrictEqual([{ text: "gulls", change: "removed" }]);
});
