import { expect, test } from "vitest";

import type { MediaModel } from "../../queries/models/models";
import { automaticEditor, automaticVideo, modelRow } from "./item-models";

const model = (id: string, family: string, state = "cold", cloud = false) =>
  ({ id, name: id, family, state, cloud, caps: {} }) as MediaModel;

test("an edit prefers a ready editor of the source's family, else the first ready", () => {
  const editors = [
    model("a", "Alpha", "resident"),
    model("b", "Beta"),
    model("c", "Beta", "resident"),
    model("d", "Cloud", "resident", true),
  ];
  expect(automaticEditor(editors, "Beta")?.id).toBe("c");
  expect(automaticEditor(editors, "Gamma")?.id).toBe("a");
  expect(automaticEditor(editors, undefined)?.id).toBe("a");
});

test("a clip continues on its own model while that can run", () => {
  const list = [model("a", "Alpha", "resident"), model("b", "Beta"), model("c", "Beta", "failed")];
  expect(automaticVideo(list, "b")?.id).toBe("b");
  expect(automaticVideo(list, "c")?.id).toBe("a");
  expect(automaticVideo(list, "image-model")?.id).toBe("a");
});

test("a Model menu ticks the class or model an item runs on", () => {
  const classes = [
    { ...model("fast", "Alpha"), comesTo: "a" },
    { ...model("quality", "Beta"), comesTo: "b" },
  ];
  // Nobody chose: the class that comes to it, else the model.
  expect(modelRow(classes, "a", undefined)).toBe("fast");
  expect(modelRow(classes, "b", undefined)).toBe("quality");
  expect(modelRow(classes, "c", undefined)).toBe("c");
  expect(modelRow([], "a", undefined)).toBe("a");
  // Chosen, a class stays a class and a model a model.
  expect(modelRow(classes, "b", "quality")).toBe("quality");
  expect(modelRow(classes, "a", "a")).toBe("a");
  // One that can't run gives way to what does.
  expect(modelRow(classes, "a", "quality")).toBe("fast");
  // Two classes on one model keep the one chosen.
  expect(modelRow([classes[0]!, { ...classes[1]!, comesTo: "a" }], "a", "quality")).toBe("quality");
});
