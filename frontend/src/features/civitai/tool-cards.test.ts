import { expect, test } from "vitest";

import type { ToolReaders } from "../../app/tools/readers";
import cards from "./tool-cards";

const links = (name: keyof typeof cards, value: Record<string, unknown>) =>
  (cards as ToolReaders)[name]!.links!(value, name);

test("a call opens the models it read or listed", () => {
  expect(links("civitai", { id: 42, name: "Harbour Style", type: "LORA", versions: [] })).toEqual([
    { label: "Harbour Style", href: "/browse/civitai/models/42" },
  ]);
  expect(links("civitai", { items: [{ id: 1, name: "A", type: "LORA" }] })).toEqual([
    { label: "A", href: "/browse/civitai/models/1" },
  ]);
});
