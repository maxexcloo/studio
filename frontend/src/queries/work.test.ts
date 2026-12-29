import { expect, test, vi } from "vitest";

import type { MediaModel } from "./models";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
const { classModel, isClass } = await import("./work");

const model = (id: string, edit = false): MediaModel => ({
  id,
  name: id,
  state: "resident",
  cloud: false,
  family: "Flux",
  caps: { kind: "image", edit },
});
const list = [model("quick"), model("quick-edit", true)];

test("A class comes to the model the server names while it is listed", () => {
  const speeds = { image: { fast: "quick", quality: "gone" }, edit: { fast: "quick-edit" } };
  expect(classModel(list, "image", "fast", speeds)?.id).toBe("quick");
  expect(classModel(list, "edit", "fast", speeds)?.id).toBe("quick-edit");
  expect(classModel(list, "image", "quality", speeds)).toBeUndefined();
  expect(classModel(list, "video", "fast", speeds)).toBeUndefined();
});

test("An edit's class comes only to a model that edits", () => {
  expect(classModel(list, "edit", "fast", { edit: { fast: "quick" } })).toBeUndefined();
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
