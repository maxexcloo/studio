import { expect, test } from "vitest";

import type { StoryboardShot } from "../../api/types.gen";
import { nextStep } from "./stills";

const shot = (id: number, has: Partial<StoryboardShot> = {}): StoryboardShot => ({
  approved: false,
  camera: "",
  characters: [],
  id,
  prompt: "A pier",
  seconds: 5,
  stale: false,
  ...has,
});
const still = { height: 9, id: 1, width: 16 };
const running = { first: 1, id: 1, status: "running" };

test("a storyboard asks for one thing at a time: make, review, then nothing", () => {
  expect(nextStep([shot(1), shot(2, { still })])).toBe("make");
  expect(nextStep([shot(1, { still, stale: true })])).toBe("make");
  expect(nextStep([shot(1, { job: running }), shot(2, { still })])).toBe("review");
  expect(nextStep([shot(1, { job: running }), shot(2, { still, approved: true })])).toBe("wait");
  expect(nextStep([shot(1, { still, approved: true })])).toBeUndefined();
});
