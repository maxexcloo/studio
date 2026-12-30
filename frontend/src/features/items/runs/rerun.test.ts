import { expect, test } from "vitest";

import type { StoreMedia } from "../../../api/types.gen";
import type { MediaModel } from "../../../queries/models/models";
import { recipeRequest, rerunRequest, takesSource } from "./rerun";

const model = (id: string, caps: object) => ({ id, name: id, caps }) as MediaModel;
const item = (kind: string, settings: object) =>
  ({ id: 9, kind, model: "own", prompt: "a cove", settings }) as StoreMedia;

const picture = item("image", {
  size: "1024x1024",
  steps: 8,
  seed: 42,
  served: "own-pool",
  loras: [{ name: "ink", strength: 0.8 }],
});
const edited = item("image", {
  size: "1024x1024",
  steps: 8,
  references: [{ id: 3, role: "reference" }],
});
const clip = item("video", {
  seconds: 6,
  steps: 8,
  negative: "blur",
  references: [{ id: 3, role: "start" }],
});

test("a tried LoRA goes with the item's own settings and source", () => {
  const loras = [{ name: "grain", strength: 1 }];
  expect(rerunRequest(picture, 1, { loras, seed: 42 })).toEqual({
    prompt: "a cove",
    size: "1024x1024",
    steps: 8,
    seed: 42,
    loras,
    count: 1,
  });
  for (const m of [edited, clip])
    expect(rerunRequest(m, 2, { loras })).toMatchObject({
      loras,
      steps: 8,
      count: 2,
      references: m.settings.references,
    });
  // Without its last LoRA it runs on none, not on what it had.
  expect(rerunRequest(picture, 1, { loras: [] }).loras).toEqual([]);
});

test("a run again takes a new seed", () => {
  const request = rerunRequest(picture, 1);
  expect(request.seed).toBeUndefined();
  expect(request.served).toBeUndefined();
});

test("a tried model keeps the prompt, shape and source and drops what was the first model's", () => {
  const image = rerunRequest(picture, 1, {}, model("other", { edit: true }));
  expect(image).toMatchObject({ prompt: "a cove", size: "1024x1024" });
  expect(image.steps).toBeUndefined();
  expect(image.loras).toBeUndefined();
  expect(rerunRequest(edited, 1, {}, model("other", { edit: true })).references).toEqual(
    edited.settings.references,
  );
  const video = rerunRequest(clip, 1, {}, model("other", { startFrame: true }));
  expect(video).toMatchObject({ negative: "blur", references: clip.settings.references });
  expect(video.steps).toBeUndefined();
});

test("a tried recipe runs its settings on the item's prompt and source", () => {
  const recipe = { settings: { steps: 20, loras: [{ name: "ink", strength: 1 }] } };
  expect(recipeRequest(picture, 1, recipe)).toEqual({
    ...recipe.settings,
    prompt: "a cove",
    count: 1,
  });
  for (const m of [edited, clip])
    expect(recipeRequest(m, 1, recipe)).toMatchObject({
      ...recipe.settings,
      references: m.settings.references,
    });
});

test("only a model that takes an item's source can run it", () => {
  expect(takesSource(picture, model("other", {}))).toBe(true);
  expect(takesSource(edited, model("other", {}))).toBe(false);
  expect(takesSource(edited, model("other", { edit: true }))).toBe(true);
  expect(takesSource(clip, model("other", {}))).toBe(false);
  expect(takesSource(clip, model("other", { startFrame: true }))).toBe(true);
  // Its own model made it, whatever it says now.
  expect(takesSource(clip, model("own", {}))).toBe(true);
});
