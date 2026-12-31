import { expect, test } from "vitest";

import type { ToolReaders } from "../../app/tools/readers";
import cards from "./tool-cards";

const links = (name: keyof typeof cards, value: Record<string, unknown>) =>
  (cards as ToolReaders)[name]!.links!(value, name);

test("a call opens the storyboard it made and each it listed", () => {
  expect(links("storyboard", { id: 4, title: "", shots: [] })).toEqual([
    { label: "Open Storyboard", href: "/storyboard/4" },
  ]);
  expect(links("storyboard", { storyboards: [{ id: 5, title: "Pier" }] })).toEqual([
    { label: "Pier", href: "/storyboard/5" },
  ]);
});
