import { expect, it } from "vitest";

import { thinkingOptions } from "./thinking";

const labels = (levels: string[], chosen: string, instead?: Record<string, string>) =>
  thinkingOptions(levels, chosen, instead).map((o) => o.label);

it("offers a model's levels in their order, with the one chosen though the model doesn't list it", () => {
  const levels = ["off", "low", "medium", "xhigh"];
  expect(labels(levels, "low")).toEqual(["Off", "Low", "Medium", "Extra High"]);
  expect(labels(levels, "high")).toEqual(["Off", "Low", "Medium", "High", "Extra High"]);
  expect(labels(levels, "")).toEqual(["Off", "Low", "Medium", "Extra High"]);
});

it("says what a level the model has refused is asked at", () => {
  const instead = { high: "medium", max: "" };
  expect(labels(["low", "medium"], "high", instead)).toEqual(["Low", "Medium", "High · Medium"]);
  expect(labels(["low", "max"], "low", instead)).toEqual(["Low", "Max · Default"]);
});
