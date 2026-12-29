import { expect, test, vi } from "vitest";

import type { MediaModel } from "./models";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
const { classKey, classModel, defaultChoice, isClass } = await import("./work");

const model = (id: string, edit = false): MediaModel => ({
  id,
  name: id,
  state: "resident",
  cloud: false,
  family: "Flux",
  caps: { kind: "image", edit },
});
const list = [model("quick"), model("quick-edit", true), model("chosen")];
const speeds = { image: { fast: "quick" }, edit: { fast: "quick-edit" } };

test("A class comes to the model chosen for it, else Studio's pick", () => {
  expect(classModel(list, "image", "fast", {}, speeds)?.id).toBe("quick");
  expect(classModel(list, "image", "fast", { imageModelFast: "chosen" }, speeds)?.id).toBe(
    "chosen",
  );
  // One no longer listed gives way, and another class's or kind's choice is its own.
  expect(classModel(list, "image", "fast", { imageModelFast: "gone" }, speeds)?.id).toBe("quick");
  expect(classModel(list, "image", "quality", { imageModelFast: "chosen" }, speeds)).toBe(
    undefined,
  );
});

test("An uncensored model goes before the standard one while it is listed", () => {
  const work = { imageModelFast: "chosen", imageModelFastUncensored: "quick-edit" };
  expect(classModel(list, "image", "fast", work, speeds)?.id).toBe("quick-edit");
  const gone = { ...work, imageModelFastUncensored: "gone" };
  expect(classModel(list, "image", "fast", gone, speeds)?.id).toBe("chosen");

  const listed = (id: string) => list.some((m) => m.id === id);
  const choice = (own: string) =>
    defaultChoice({ imageModel: "chosen", imageModelUncensored: own }, "image", listed);
  expect(["quick", "quality", "gone", ""].map(choice)).toEqual([
    "quick",
    "quality",
    "chosen",
    "chosen",
  ]);
});

test("An edit's class takes the image choice only where it edits", () => {
  expect(classKey("edit", "fast")).toBe("imageModelFast");
  expect(classModel(list, "edit", "fast", { imageModelFast: "chosen" }, speeds)?.id).toBe(
    "quick-edit",
  );
});

test("Only Fast and Quality name a class", () => {
  expect(["fast", "quality", "turbo", "toString", "", undefined].map(isClass)).toEqual([
    true,
    true,
    false,
    false,
    false,
    false,
  ]);
});
