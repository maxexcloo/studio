import { expect, it } from "vitest";

import { levelAt, thinkingOptions } from "./thinking";

it("names a model's levels in their order", () => {
  expect(thinkingOptions(["off", "low", "xhigh"]).map((o) => o.label)).toEqual([
    "Off",
    "Low",
    "Extra High",
  ]);
});

it("shows the nearest level a model has to the one chosen", () => {
  const levels = ["off", "low", "medium", "xhigh"];
  for (const [chosen, shown] of [
    ["", ""],
    ["off", "off"],
    ["medium", "medium"],
    ["minimal", "low"],
    ["high", "medium"],
    ["max", "xhigh"],
  ] as const)
    expect(levelAt(levels, chosen)).toBe(shown);
  expect(levelAt(["off", "high"], "low")).toBe("high");
  expect(levelAt([], "high")).toBe("high");
});
