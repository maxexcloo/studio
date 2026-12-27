import { expect, test } from "vitest";

import type { CompareComparison } from "../../api/types.gen";
import { matrixOf } from "./matrix";
import { sidesOf } from "./sides";

const variant = (position: number, model: string, prompt: string, seed: number, status = "done") =>
  ({ position, model, prompt, seed, status, kind: "image", label: "", media: [] }) as never;
const read = (variants: never[]) => {
  const c = { id: 1, prompt: "", variants } as unknown as CompareComparison;
  return matrixOf(
    c,
    sidesOf(
      c,
      (id) => id,
      () => undefined,
    ),
  );
};

test("a matrix has a row for each prompt and image, a column for each model and what each model has waiting", () => {
  const m = read([
    variant(0, "moss", "a gum tree", 1),
    variant(1, "fern", "a gum tree", 1),
    variant(2, "moss", "a wattle", 1),
    variant(3, "fern", "a wattle", 1),
    variant(4, "moss", "a gum tree", 2, "held"),
    variant(5, "fern", "a gum tree", 2, "held"),
  ])!;
  expect(m.models).toEqual(["moss", "fern"]);
  expect(m.rows.map((r) => r.name)).toEqual([
    "Prompt 1 · Image 1",
    "Prompt 1 · Image 2",
    "Prompt 2",
  ]);
  expect(m.rows[2]!.cells.map((c) => c.map((s) => s.variant.position))).toEqual([[2], [3]]);
  expect(m.held).toEqual({ moss: 1, fern: 1 });
});

test("a comparison of models alone, or of prompts alone, isn't a matrix", () => {
  expect(read([variant(0, "moss", "a", 1), variant(1, "fern", "a", 1)])).toBeUndefined();
  expect(read([variant(0, "moss", "a", 1), variant(1, "moss", "b", 1)])).toBeUndefined();
});
