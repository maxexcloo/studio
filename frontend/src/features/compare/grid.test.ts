import { expect, test } from "vitest";

import type { CompareComparison } from "../../api/types.gen.ts";
import { distinct, sidesOf, strengthOf } from "../viewer/compare/compare-sides.ts";
import { fit, matrixOf } from "./grid.ts";

test("The grid takes the columns that show its cells largest, and scrolls once they would be too small", () => {
  // Two square sides sit side by side on a wide screen and stack on a tall one.
  expect(fit(2, 1600, 800, 1, 8, 32)).toEqual({ columns: 2, width: 768 });
  expect(fit(2, 390, 640, 1, 8, 32)).toEqual({ columns: 1, width: 284 });
  expect(fit(7, 1600, 800, 1, 8, 32).columns).toBe(4);
  // Seven would be under the least width on a phone, so two columns scroll.
  expect(fit(7, 390, 640, 1, 8, 32)).toEqual({ columns: 2, width: 191 });
});

test("Labels drop the parts they all share", () => {
  expect(distinct(["Krea 2 Turbo · Fast · 8 Steps", "Z-Image Turbo · Fast · 4 Steps"])).toEqual([
    "Krea 2 Turbo · 8 Steps",
    "Z-Image Turbo · 4 Steps",
  ]);
  expect(distinct(["Plain", "Plain"])).toEqual(["Plain", "Plain"]);
});

test("Only a side whose one LoRA ran at several strengths has a strength to save", () => {
  const made = (...labels: string[]) =>
    ({
      variants: labels.map((label, i) => ({ label, media: [{ id: i + 1 }] })),
    }) as unknown as CompareComparison;
  expect(strengthOf(made("ink -0.5", "ink 0.8"), 1)).toEqual({ name: "ink", strength: -0.5 });
  expect(strengthOf(made("Without", "ink 0.8"), 2)).toBeUndefined();
  expect(strengthOf(made("ink 0", "ink 0.8"), 1)).toBeUndefined();
  expect(strengthOf(made("ink 0.4 + film 1", "ink 0.8 + film 1"), 1)).toBeUndefined();
});

const variant = (
  position: number,
  model: string,
  prompt: string,
  seed: number | string,
  status = "done",
) => ({ position, model, prompt, seed, status, kind: "image", label: "", media: [] }) as never;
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

test("seeds too long for a number keep rows of their own", () => {
  const [a, b] = ["9223372036854775808", "9223372036854775809"];
  const m = read([
    variant(0, "moss", "a gum tree", a),
    variant(1, "fern", "a gum tree", a),
    variant(2, "moss", "a gum tree", b),
    variant(3, "fern", "a gum tree", b),
  ])!;
  expect(m.rows).toHaveLength(2);
});
