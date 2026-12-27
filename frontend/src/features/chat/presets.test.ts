import { expect, it } from "vitest";

import type { ChatModel } from "../../queries/chat";
import { activePreset, offeredPresets, setupOf } from "./presets";

const model = (id: string, more: Partial<ChatModel> = {}): ChatModel => ({
  id,
  name: id,
  cloud: false,
  images: false,
  documents: false,
  reasoning: false,
  member: false,
  unreviewed: false,
  ...more,
});

it("offers only presets whose model the picker lists, A–Z", () => {
  const presets = [
    { name: "Writer", model: "one" },
    { name: "Pooled", model: "pooled" },
    { name: "Gone", model: "gone" },
    { name: "Helper", model: "one" },
  ];
  const offered = offeredPresets(presets, [model("one"), model("pooled", { member: true })]);
  expect(offered.map((p) => p.preset.name)).toEqual(["Helper", "Writer"]);
});

it("matches a chat to a preset until any part of its setup changes", () => {
  const preset = {
    name: "Helper",
    model: "one",
    thinking: "low",
    instructions: "Answer briefly.\n",
    servers: ["a", "b"],
  };
  const setup = { ...setupOf(preset), instructions: "Answer briefly.", servers: ["b", "a"] };
  expect(activePreset([preset], setup)).toBe(preset);
  for (const change of [
    { model: "two" },
    { thinking: "" },
    { instructions: "Answer at length." },
    { variety: "high" },
    { servers: ["a"] },
  ])
    expect(activePreset([preset], { ...setup, ...change })).toBeUndefined();
});
