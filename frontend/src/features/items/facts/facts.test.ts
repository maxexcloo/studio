import { expect, test } from "vitest";

import type { StoreMedia } from "../../../api/types.gen";
import type { Model } from "../../../queries/models/models";
import { headingParts } from "./facts";

const media = (over: Partial<StoreMedia> = {}) =>
  ({
    createdAt: Date.now(),
    height: 1024,
    kind: "image",
    model: "flux",
    origin: "composer",
    settings: {},
    width: 1024,
    ...over,
  }) as StoreMedia;
const listed = {
  id: "flux",
  name: "Flux 2",
  capabilities: { defaultSize: "1024x1024", defaultSteps: 20 },
} as unknown as Model;
const model = { id: "flux", name: "Flux 2", listed };

test("an untitled picture or video leads with its model and shows even a default size", () => {
  expect(headingParts(media({ settings: { steps: 20 } } as Partial<StoreMedia>), model)).toEqual({
    title: undefined,
    meta: "1024 × 1024",
  });
  const video = headingParts(media({ kind: "video", duration: 5 }), model);
  expect(video.title).toBeUndefined();
  expect(video.meta).toMatch(/^1024 × 1024 · \S/);
});

test("a title leads where there is one, and the kind where no model is known", () => {
  expect(headingParts(media({ title: "Quay" }), model)).toEqual({
    title: "Quay",
    meta: "1024 × 1024",
  });
  expect(headingParts(media({ model: "" }), { id: "" }).title).toBe("Image");
});

test("audio leads with its label and leaves out its picture's size", () => {
  const audio = headingParts(media({ kind: "audio", prompt: "Sea shanty, slow" }), model);
  expect(audio).toEqual({ title: "Sea shanty", meta: "" });
});

test("an unknown size is left out", () => {
  expect(headingParts(media({ height: 0, width: 0 }), model).meta).toBe("");
});
