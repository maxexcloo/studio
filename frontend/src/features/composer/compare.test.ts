import { expect, test } from "vitest";

import { loraMixes, variantCount } from "./compare";
import type { Compare } from "./draft";

const setup = (patch: Partial<Compare>): Compare => ({
  axis: "lora",
  values: [],
  loras: [
    { name: "ink", strengths: [0.5, 1] },
    { name: "grain", strengths: [0.8] },
  ],
  ...patch,
});
const names = (c: Compare) =>
  loraMixes(c).map((mix) => mix.map((l) => `${l.name} ${l.strength}`).join(" + "));

test("each LoRA runs alone at each of its own strengths", () => {
  expect(names(setup({}))).toEqual(["ink 0.5", "ink 1", "grain 0.8"]);
  expect(names(setup({ without: true }))).toEqual(["", "ink 0.5", "ink 1", "grain 0.8"]);
});

test("Mix runs every combination, and Without leaves each LoRA out in turn", () => {
  expect(names(setup({ mix: true }))).toEqual(["ink 0.5 + grain 0.8", "ink 1 + grain 0.8"]);
  expect(names(setup({ mix: true, without: true }))).toEqual([
    "",
    "grain 0.8",
    "ink 0.5",
    "ink 0.5 + grain 0.8",
    "ink 1",
    "ink 1 + grain 0.8",
  ]);
});

test("the count matches the runs, and a LoRA without strengths adds none", () => {
  for (const patch of [{}, { without: true }, { mix: true }, { mix: true, without: true }]) {
    const c = setup(patch);
    expect(variantCount(c)).toBe(loraMixes(c).length);
  }
  const one = setup({
    mix: true,
    loras: [
      { name: "ink", strengths: [0.5, 1] },
      { name: "grain", strengths: [] },
    ],
  });
  expect(names(one)).toEqual(["ink 0.5", "ink 1"]);
  expect(variantCount(one)).toBe(2);
});
