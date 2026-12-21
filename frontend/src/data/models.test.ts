import { expect, test } from "vitest";

import { firstReady, named, preferred } from "./models.ts";

test("a default model wins over the item's own, which wins over the first", () => {
  const models = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(preferred(models, "c", "b")?.id).toBe("c");
  expect(preferred(models, "gone", "b")?.id).toBe("b");
  expect(preferred(models, "", undefined)?.id).toBe("a");
  expect(preferred([], "a")).toBeUndefined();
});

test("first ready starts on Radiance's resident model, else its first, never a cloud one", () => {
  const cloud = { id: "cloud/image", state: "resident", cloud: true };
  const cold = { id: "a", state: "cold", cloud: false };
  expect(firstReady([cloud, cold, { id: "b", state: "resident", cloud: false }])?.id).toBe("b");
  expect(firstReady([cloud, cold])?.id).toBe("a");
  expect(firstReady([cloud])).toBeUndefined();
});

test("a stored ID is named only by a name that isn't the ID itself", () => {
  expect(named("lighthouse-iq8r", undefined, "Lighthouse")).toBe("Lighthouse");
  expect(
    named("minimax-h3-image-2step-i8", undefined, "minimax-h3-image-2step-i8"),
  ).toBeUndefined();
  expect(named("film-grain", null, "")).toBeUndefined();
});
