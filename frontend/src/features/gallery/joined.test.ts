import { expect, test } from "vitest";

import { joined } from "./joined";

test("values that read the same are one chip that stands for them all", () => {
  const values = [
    { value: "a", count: 2, label: "Moss" },
    { value: "b", count: 1, label: "Fern" },
    { value: "c", count: 3, label: "Moss" },
  ];
  expect(joined(values, (v) => v.label ?? "").map((v) => [v.label, v.count, v.ids])).toEqual([
    ["Moss", 5, ["a", "c"]],
    ["Fern", 1, ["b"]],
  ]);
});
