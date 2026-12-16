import { expect, test, vi } from "vitest";

import type { StoreMedia } from "../../api/types.gen.ts";
import { media } from "../../data/fixtures.ts";
import { differences } from "./differences.ts";

// The real one sits beside the browser's query hooks.
vi.mock("../../queries/models", () => ({
  modelName: (models: { id: string; name: string }[], id: string) =>
    models.find((m) => m.id === id)?.name ?? id,
}));

const models = [
  { id: "kromoss", name: "Kromoss" },
  { id: "moss", name: "MOSS Turbo" },
] as never;
/** The badge of each tile in a run of one prompt with these differences. */
const badges = (...changes: Partial<StoreMedia>[]) => {
  const cells = changes.map((change, i) => ({
    type: "media" as const,
    item: media(i + 1, { prompt: "a fjord", model: "kromoss", ...change }),
  }));
  const differs = differences(cells, models);
  return cells.map((c) => differs.get(c.item.id)?.badge);
};

test("the model shows when it varies", () => {
  expect(badges({}, { model: "moss" })).toEqual(["Kromoss", "MOSS Turbo"]);
});

test("a shared model gives way to what varies, such as a LoRA's short name", () => {
  const lora = (name: string) => ({ settings: { loras: [{ name, strength: 1 }] } });
  expect(badges(lora("detail.safetensors"), lora("grain"), {})).toEqual([
    "detail 1",
    "grain 1",
    "No LoRA",
  ]);
});

test("several differences fill the badge in order, as many as fit", () => {
  expect(
    badges(
      { settings: { steps: 8, guidance: 1 } },
      { model: "moss", settings: { steps: 4, guidance: 3 } },
    ),
  ).toEqual(["Kromoss · 8 Steps", "MOSS Turbo · 4 Steps"]);
});

test("nothing that differs, or only the seed, or a lone tile shows no badge", () => {
  expect(badges({}, {})).toEqual([undefined, undefined]);
  expect(badges({ settings: { seed: 1 } }, { settings: { seed: 2 } })).toEqual([
    undefined,
    undefined,
  ]);
  expect(badges({ model: "moss" })).toEqual([undefined]);
});

test("a badge prefers what the fewest related tiles share", () => {
  expect(
    badges(
      { settings: { guidance: 1, steps: 8 } },
      { settings: { guidance: 2, steps: 8 } },
      { settings: { guidance: 1, loras: [{ name: "grain", strength: 1 }], steps: 4 } },
    ),
  ).toEqual(["No LoRA · 8 Steps", "No LoRA · CFG 2", "grain 1 · 4 Steps"]);
});
