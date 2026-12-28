import { expect, test } from "vitest";

import { dreamKeys } from "../../data/plugins/dream/queries";
import { readBy } from "./shown-queries";

test("Dream's projects refresh behind every page, as their menus list them", () => {
  expect(readBy(dreamKeys.projects, "images", "/images")).toBe(true);
  expect(readBy(dreamKeys.projects, "chat", "/chat")).toBe(true);
});

test("Dream's own reads wait until Dream or its settings show", () => {
  const state = ["plugin", "dream", "state"];
  expect(readBy(state, "images", "/images")).toBe(false);
  expect(readBy(state, "dream", "/dream")).toBe(true);
  expect(readBy(state, "images", "/dream-settings/projects")).toBe(true);
});
