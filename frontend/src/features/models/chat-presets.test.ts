import { expect, it } from "vitest";

import type { ChatModel } from "../../queries/models/assistant";
import {
  activePreset,
  mergePresets,
  offeredPresets,
  presetId,
  presetLabel,
  presetName,
  presetSubtitle,
  setupOf,
  withPreset,
} from "./chat-presets";

const model = (id: string, more: Partial<ChatModel> = {}): ChatModel => ({
  id,
  name: id,
  cloud: false,
  images: false,
  documents: false,
  reasoning: false,
  member: false,
  unreviewed: false,
  disabled: false,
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
    { temperature: 0 },
    { topP: 0.9 },
    { fallbackModel: "two" },
  ])
    expect(activePreset([preset], { ...setup, ...change })).toBeUndefined();
});

it("reads a cloud model's unset thinking as Low", () => {
  const preset = { name: "Helper", model: "cloud/one" };
  expect(activePreset([preset], { ...setupOf(preset), thinking: "low" })).toBe(preset);
  expect(activePreset([preset], { ...setupOf(preset), thinking: "high" })).toBeUndefined();
});

it("lists everyone's presets with the account's own, whose names win", () => {
  const own = [{ name: "helper", model: "one" }];
  const everyones = [
    { name: "Helper", model: "two" },
    { name: "Writer", model: "two" },
  ];
  expect(mergePresets(own, everyones)).toEqual([own[0], { ...everyones[1], everyone: true }]);
  expect(mergePresets(undefined, undefined)).toEqual([]);
});

it("saves a preset in place of the one it was or shares a name with", () => {
  const own = [
    { name: "Helper", model: "one" },
    { name: "Writer", model: "one" },
  ];
  expect(withPreset(own, { name: "helper", model: "two" })).toEqual([
    own[1],
    { name: "helper", model: "two" },
  ]);
  expect(withPreset(own, { name: "Editor", model: "one" }, "Writer")).toEqual([
    own[0],
    { name: "Editor", model: "one" },
  ]);
});

it("names a preset by whose it is, and reads its name back", () => {
  const own = presetId({ name: "Brief: Helper", model: "one" });
  expect(own).toBe("preset:own:Brief: Helper");
  expect(presetName(own)).toBe("Brief: Helper");
  expect(presetId({ name: "Helper", model: "one", everyone: true })).toBe("preset:everyone:Helper");
  expect(presetName("cloud/one")).toBeUndefined();
});

it("avoids repeating the model name when a preset already includes it", () => {
  expect(presetLabel("DeepSeek Flash · ERP", "DeepSeek Flash")).toBe("DeepSeek Flash · ERP");
  expect(presetLabel("Brief Helper", "DeepSeek Flash")).toBe("Brief Helper · DeepSeek Flash");
  expect(presetSubtitle("DeepSeek Flash · ERP", "DeepSeek Flash")).toBeUndefined();
  expect(presetSubtitle("Brief Helper", "DeepSeek Flash")).toBe("DeepSeek Flash");
});
