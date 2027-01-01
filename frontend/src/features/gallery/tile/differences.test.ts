import { expect, test } from "vitest";

import type { StoreMedia } from "../../../api/types.gen.ts";
import { media } from "../../../data/items/fixtures.ts";
import { contrast } from "./contrast.ts";
import { captionLoras, differences, lineOf, saysModel, unsaidLoras } from "./differences.ts";

/** The badge of each tile in a run of one prompt with these differences. */
const badges = (...changes: Partial<StoreMedia>[]) => {
  const cells = changes.map((change, i) => ({
    item: media(i + 1, { prompt: "a fjord", modelName: "Kromoss", ...change }),
  }));
  const differs = differences(cells);
  return cells.map((c) => {
    const badge = differs.get(c.item.id)?.badge;
    return badge && lineOf(badge);
  });
};

test("the model shows when it varies", () => {
  expect(badges({}, { modelName: "MOSS Turbo" })).toEqual(["Kromoss", "MOSS Turbo"]);
});

test("a shared model gives way to what varies, such as a LoRA's short name", () => {
  const lora = (name: string) => ({ settings: { loras: [{ name, strength: 1 }] } });
  expect(badges(lora("detail.safetensors"), lora("grain"), {})).toEqual([
    "1 detail",
    "1 grain",
    "No LoRA",
  ]);
});

test("several differences fill the badge in order, as many as fit", () => {
  expect(
    badges(
      { settings: { steps: 8, guidance: 1 } },
      { modelName: "MOSS Turbo", settings: { steps: 4, guidance: 3 } },
    ),
  ).toEqual(["Kromoss · 8 Steps", "MOSS Turbo · 4 Steps"]);
});

test("nothing that differs, or only the seed, or a lone tile shows no badge", () => {
  expect(badges({}, {})).toEqual([undefined, undefined]);
  expect(badges({ settings: { seed: 1 } }, { settings: { seed: 2 } })).toEqual([
    undefined,
    undefined,
  ]);
  expect(badges({ modelName: "MOSS Turbo" })).toEqual([undefined]);
});

test("a badge prefers what the fewest related tiles share", () => {
  expect(
    badges(
      { settings: { guidance: 1, steps: 8 } },
      { settings: { guidance: 2, steps: 8 } },
      { settings: { guidance: 1, loras: [{ name: "grain", strength: 1 }], steps: 4 } },
    ),
  ).toEqual(["No LoRA · 8 Steps", "No LoRA · CFG 2", "1 grain · 4 Steps"]);
});

test("items side by side are named by what differs, never by what they share", () => {
  const teapot = { prompt: "a teapot on a sill, morning", settings: { seed: 1 } };
  const apple = { prompt: "a winged apple", title: "Winged Apple", settings: { seed: 2 } };
  expect(contrast([media(1, teapot), media(2, apple)])).toMatchObject({
    labels: ["Prompt", "Seed"],
    names: ["a teapot on a sill, morning", "Winged Apple"],
  });
  const seeds = [media(1, { settings: { seed: 1 } }), media(2, { settings: { seed: 2 } })];
  expect(contrast(seeds).names).toEqual(["Seed 1", "Seed 2"]);
});

test("edits of one picture omit prompt and seed in the gallery, while side by side keeps every difference", () => {
  const edits = [
    media(1, { prompt: "a fjord, dusk", parentId: 9, settings: { seed: 1, steps: 8 } }),
    media(2, { prompt: "a fjord, dusk, red boat", parentId: 9, settings: { seed: 2, steps: 4 } }),
  ];
  const cells = edits.map((item) => ({ item }));
  expect(lineOf(differences(cells).get(2)!.parts)).toBe("4 Steps");
  const promptAndSeedOnly = [
    media(3, { prompt: "a fjord, dusk", parentId: 10, settings: { seed: 1 } }),
    media(4, { prompt: "a fjord, dusk, red boat", parentId: 10, settings: { seed: 2 } }),
  ].map((item) => ({ item }));
  expect(differences(promptAndSeedOnly).size).toBe(0);
  const { labels, names, parts } = contrast(edits);
  expect(labels).toEqual(["Prompt", "Steps", "Seed"]);
  expect(names).toEqual(["8 Steps", "red boat · 4 Steps"]);
  expect(parts[1].map((p) => p.text)).toEqual(["red boat", "4 Steps", "Seed 2"]);
});

test("side by side, a LoRA leads with its strength, so a narrow side never cuts it off", () => {
  const at = (id: number, strength: number) =>
    media(id, {
      loraNames: { detail: "Detail Tweaker 2" },
      settings: { loras: [{ name: "detail", strength }] },
    });
  const { names, parts } = contrast([at(1, 0.4), at(2, 0.8), media(3)]);
  expect(names).toEqual(["0.4 Detail Tweaker 2", "0.8 Detail Tweaker 2", "No LoRA"]);
  expect(parts[1].map((p) => p.text)).toEqual(["LoRA 0.8 Detail Tweaker 2"]);
});

test("a tile's line gives values", () => {
  const cells = [{ modelName: "Kromoss" }, { modelName: "MOSS Turbo", width: 512 }].map(
    (change, i) => ({
      item: media(i + 1, { prompt: "a fjord", ...change }),
    }),
  );
  const { parts } = differences(cells).get(2)!;
  expect(lineOf(parts)).toMatch(/^MOSS Turbo · 512 × \d+$/);
});

test("a caption leaves out the LoRAs its differences name and keeps those the run shares", () => {
  const items = [0.4, 0.8].map((strength, i) =>
    media(i + 1, {
      prompt: "a fjord",
      settings: {
        loras: [
          { name: "detail", strength },
          { name: "grain", strength: 1 },
        ],
      },
    }),
  );
  const differs = differences(items.map((item) => ({ item }))).get(2)!;
  const names = (said?: typeof differs.parts) => unsaidLoras(items[1], said).map((l) => l.name);
  expect(lineOf(differs.parts)).toBe("0.8 detail");
  expect(names(differs.parts)).toEqual(["grain"]);
  expect(names(differs.badge)).toEqual(["grain"]);
  expect(names()).toEqual(["detail", "grain"]);
});

test("a caption writes each LoRA strength first by name, without those said or unnamed", () => {
  const item = media(1, {
    loraNames: { detail: "Detail Tweaker", grain: "Film Grain", gone: "gone" },
    settings: {
      loras: [
        { name: "detail", strength: 0.8 },
        { name: "grain", strength: 1 },
        { name: "gone", strength: 0.5 },
      ],
    },
  });
  expect(captionLoras(item)).toEqual(["0.8 Detail Tweaker", "1 Film Grain"]);
  const said = [{ label: "LoRA", value: "", text: "", short: "", lora: "detail" }];
  expect(captionLoras(item, said)).toEqual(["1 Film Grain"]);
});

test("a caption leaves out the model only where its differences name it", () => {
  const items = [
    { modelName: "Kromoss", width: 512 },
    { modelName: "MOSS Turbo", width: 1024 },
  ].map((change, i) => media(i + 1, { prompt: "a fjord", ...change }));
  const between = (all: typeof items) => differences(all.map((item) => ({ item }))).get(2)!.parts;
  expect(saysModel(between(items))).toBe(true);
  expect(saysModel(between(items.map((m) => ({ ...m, modelName: "Kromoss" }))))).toBe(false);
  expect(saysModel()).toBe(false);
});
