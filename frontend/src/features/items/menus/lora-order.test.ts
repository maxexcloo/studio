import { expect, test } from "vitest";

import type { Lora } from "../../../queries/library/library";
import { inOrder, toggledLora, tried } from "./lora-order";

const lora = (name: string, more: Partial<Lora> = {}) =>
  ({ name, rating: "", strength: 0.8, uses: 0, ...more }) as Lora;

test("LoRAs go A–Z by title whatever their use or rating, then those not reviewed A–Z", () => {
  const list = [
    lora("b"),
    lora("a"),
    lora("new", { unreviewed: true, uses: 50 }),
    lora("file-9", { unreviewed: true }),
    lora("used", { uses: 9 }),
    lora("liked", { rating: "star" }),
    lora("gone", { hidden: true }),
    lora("fast", { role: "speed" }),
    lora("fixer", { role: "edit" }),
  ];
  const names = (editing: boolean) =>
    inOrder(list, (n) => (n === "file-9" ? "Early" : n), editing).map((l) => l.name);
  expect(names(false)).toEqual(["a", "b", "liked", "used", "file-9", "new"]);
  expect(names(true)).toContain("fixer");
});

test("a LoRA is tried at its default strength, and one with none at 1", () => {
  expect(tried(lora("ink")).run).toEqual({ name: "ink", strength: 0.8 });
  expect(tried(lora("bare", { strength: 0 })).run.strength).toBe(1);
  expect(tried(lora("narrow", { strength: 0, range: [0, 0.6] })).run.strength).toBe(0.6);
});

test("a slider is never tried at nothing, and offers both its words", () => {
  const slider = { positive: "Older", negative: "Younger" } as Lora["slider"];
  const { run, sides } = tried(lora("age", { strength: 0, slider, range: [-3, 3] }));
  expect(run.strength).toBe(1);
  expect(sides.map((s) => [s.word, s.run.strength])).toEqual([
    ["Older", 1],
    ["Younger", -1],
  ]);
});

test("pressing a LoRA puts it on the others, or takes it off", () => {
  const ink = { name: "ink", strength: 1 },
    grain = { name: "grain", strength: 0.5 };
  expect(toggledLora([ink], grain)).toEqual([ink, grain]);
  expect(toggledLora([ink, grain], { name: "ink", strength: 0.8 })).toEqual([grain]);
});
