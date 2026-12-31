import { expect, it } from "vitest";

import { thinkingOptions } from "./thinking";

const labels = (levels: string[], chosen: string) =>
  thinkingOptions(levels, chosen).map((o) => o.label);

it("offers a model's levels in their order, with the one chosen though the model doesn't list it", () => {
  const levels = ["off", "low", "medium", "xhigh"];
  expect(labels(levels, "low")).toEqual(["Off", "Low", "Medium", "Extra High"]);
  expect(labels(levels, "high")).toEqual(["Off", "Low", "Medium", "High", "Extra High"]);
  expect(labels(levels, "")).toEqual(["Off", "Low", "Medium", "Extra High"]);
});
