import { expect, it } from "vitest";

import { findTrails } from "./find";
import type { Trail } from "./steps";

const trail = (ref: string, more: Partial<Trail> = {}): Trail => ({
  ref,
  name: ref,
  steps: 1,
  latest: 0,
  covers: [],
  text: ref.toLowerCase(),
  making: false,
  pinned: false,
  videos: false,
  models: [],
  ...more,
});
const trails = [
  trail("Boat", { latest: 5, first: 9, steps: 2, videos: true, models: ["one"] }),
  trail("Attic", { latest: 8, first: 4, steps: 6, pinned: true, models: ["two"] }),
  trail("Cove", { latest: 1, steps: 4 }),
];
const found = (by: Parameters<typeof findTrails>[1]) => findTrails(trails, by).map((t) => t.ref);

it("keeps the sessions a search and each filter ask for", () => {
  expect(found({ q: " boat " })).toEqual(["Boat"]);
  expect(found({ videos: true })).toEqual(["Boat"]);
  expect(found({ pinned: true })).toEqual(["Attic"]);
  expect(found({ model: "two" })).toEqual(["Attic"]);
  expect(found({ q: "attic", model: "one" })).toEqual([]);
});

it("sorts by latest change unless asked for another, one not yet made being newest", () => {
  expect(found({})).toEqual(["Attic", "Boat", "Cove"]);
  expect(found({ sort: "name" })).toEqual(["Attic", "Boat", "Cove"]);
  expect(found({ sort: "steps" })).toEqual(["Attic", "Cove", "Boat"]);
  expect(found({ sort: "newest" })).toEqual(["Cove", "Boat", "Attic"]);
});
