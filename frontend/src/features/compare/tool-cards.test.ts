import { expect, test } from "vitest";

import type { ToolReaders } from "../../app/tools/readers";
import cards from "./tool-cards";

const resolve = {
  model: (id: string) => ({ "flux-2": "Flux 2" })[id] ?? id,
  lora: (id: string) => ({ glow: "Soft Glow" })[id] ?? id,
};
const info = (name: keyof typeof cards, args: Record<string, unknown>, value: unknown) =>
  (cards as ToolReaders)[name]!.info!({ name, args, value, resolve })!;
const links = (name: keyof typeof cards, value: Record<string, unknown>) =>
  (cards as ToolReaders)[name]!.links!(value, name);

test("a call opens the comparison it ran", () => {
  expect(links("variants", { id: 7, jobIds: [1, 2] })).toEqual([
    { label: "Open Comparison", href: "/compare/7" },
  ]);
});

test("a call lists comparisons in Studio's words", () => {
  expect(
    info(
      "comparisons",
      { action: "list" },
      { comparisons: [{ id: 4, title: "Fog", prompt: "p", status: "done", variants: [{}, {}] }] },
    ).rows,
  ).toEqual([{ title: "Fog", badges: ["Done", "2 Variants"], detail: "p" }]);
});
