import { expect, test } from "vitest";

import { matches } from "./search";
import { byName } from "./sort";

test("a search finds its words in any order", () => {
  expect(matches("Flux Dev Q4", "q4 flux")).toBe(true);
  expect(matches("Flux Dev Q4", "flux q8")).toBe(false);
  expect(matches("Flux Dev Q4", "  ")).toBe(true);
});

test("names sort numbers by value", () => {
  const names = ["v10", "v2", "v1"].map((name) => ({ name }));
  expect(names.sort(byName).map((n) => n.name)).toEqual(["v1", "v2", "v10"]);
});
