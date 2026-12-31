import { expect, test } from "vitest";

import { wantedFrom } from "./project-wants";

const lora = { key: "0:70", name: "Ink Wash", base: "Flux.1 D", strength: 1, version: 70 };
const runs = (base: string) => base === "Flux.1 D";

test("each LoRA not installed is wanted once, by its Civitai version, else by its name", () => {
  const item = {
    used: [],
    loras: [
      lora,
      { ...lora, version: 71, name: "Charcoal", installed: "charcoal" },
      { key: "1:", name: "soft_light.safetensors", base: "", strength: 1 },
      { key: "2:", name: "Not Listed by Civitai", base: "", strength: 1 },
    ],
  };
  expect(wantedFrom([item, item], "reddit", runs)).toEqual([
    {
      kind: "lora",
      name: "Ink Wash",
      from: "https://civitai.com/model-versions/70",
      source: {
        kind: "lora",
        site: "reddit",
        title: "Ink Wash",
        link: "https://civitai.com/model-versions/70",
      },
    },
    {
      kind: "lora",
      name: "soft_light.safetensors",
      from: "soft light",
      source: { kind: "lora", site: "reddit", title: "soft_light.safetensors" },
    },
  ]);
});

test("a model comes first, by its base, and only where nothing here runs it", () => {
  const items = [
    { base: "Flux.1 D", used: [], loras: [] },
    { base: "Pony", used: [], loras: [{ ...lora, base: "Pony" }] },
  ];
  expect(wantedFrom(items, "civitai", runs).map((w) => [w.kind, w.from])).toEqual([
    ["model", "Pony"],
    ["lora", "https://civitai.com/model-versions/70"],
  ]);
});
