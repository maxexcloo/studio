import { expect, test } from "vitest";

import type { Compare } from "../draft/draft";
import { loraMixes, loraVariants, strengthSweep } from "./compare";

const c: Compare = {
  axis: "lora",
  values: [],
  loras: [
    { name: "glow", values: ["0.6", "1"] },
    { name: "grain", values: ["0.8"] },
  ],
};

test("each compared LoRA runs alone at its own strengths, then without any", () => {
  expect(loraVariants({ ...c, without: true })).toEqual([
    [{ name: "glow", strength: 0.6 }],
    [{ name: "glow", strength: 1 }],
    [{ name: "grain", strength: 0.8 }],
    [],
  ]);
  expect(loraVariants({ axis: "lora", values: [], without: true })).toEqual([]);
});

test("a mix runs every combination of each LoRA's strengths", () => {
  expect(loraMixes(c)).toEqual([
    [
      { name: "glow", strength: 0.6 },
      { name: "grain", strength: 0.8 },
    ],
    [
      { name: "glow", strength: 1 },
      { name: "grain", strength: 0.8 },
    ],
  ]);
  expect(loraVariants({ ...c, mix: true })).toHaveLength(2);
});

test("a LoRA's strengths stay within what Studio takes", () => {
  expect(strengthSweep([-20, 20])).toEqual(["-16", "-8", "0", "8", "16"]);
  expect(strengthSweep([0, 1])).toEqual(["0", "0.3", "0.5", "0.8", "1"]);
});
