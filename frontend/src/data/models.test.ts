import { expect, test } from "vitest";

import { firstReady, loraStrength, named } from "./models.ts";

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

test("a LoRA runs at its record's strength, below zero too, and at 1 without one", () => {
  expect(loraStrength({ strength: -0.6 })).toBe(-0.6);
  expect(loraStrength({})).toBe(1);
  expect(loraStrength()).toBe(1);
});
