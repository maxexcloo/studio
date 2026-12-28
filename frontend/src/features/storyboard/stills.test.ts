import { expect, test } from "vitest";

import type { StoryboardShot, StoryboardStoryboard } from "../../api/types.gen";
import { nextStep } from "./stills";

const shot = (id: number, has: Partial<StoryboardShot> = {}): StoryboardShot => ({
  approved: false,
  camera: "",
  characters: [],
  clipStale: false,
  id,
  length: 5,
  prompt: "A pier",
  seconds: 5,
  stale: false,
  ...has,
});
const board = (
  shots: StoryboardShot[],
  has: Partial<StoryboardStoryboard> = {},
): StoryboardStoryboard => ({
  aspect: "16:9",
  brief: "",
  characters: [],
  createdAt: 0,
  id: 1,
  imageModel: "",
  joining: false,
  length: 0,
  shots,
  title: "Pier",
  updatedAt: 0,
  videoModel: "",
  videoStale: false,
  writing: false,
  ...has,
});
const still = { height: 9, id: 1, width: 16 };
const running = { first: 1, id: 1, status: "running" };
const approved = { still, approved: true };
const filmed = { ...approved, clip: still };

test("a storyboard asks for one thing at a time, from stills to the video", () => {
  expect(nextStep(board([]))).toBeUndefined();
  expect(nextStep(board([shot(1), shot(2, { still })]))).toBe("stills");
  expect(nextStep(board([shot(1, { still, stale: true })]))).toBe("stills");
  expect(nextStep(board([shot(1, { job: running }), shot(2, { still })]))).toBe("review");
  expect(nextStep(board([shot(1, { job: running }), shot(2, filmed)]))).toBe("drawing");
  expect(nextStep(board([shot(1, approved), shot(2, { ...approved, clipJob: running })]))).toBe(
    "video",
  );
  expect(nextStep(board([shot(1, { ...approved, clipJob: running }), shot(2, filmed)]))).toBe(
    "filming",
  );
  expect(nextStep(board([shot(1, filmed)], { joining: true }))).toBe("filming");
  expect(nextStep(board([shot(1, filmed)], { video: still }))).toBe("watch");
  expect(nextStep(board([shot(1, filmed)], { video: still, videoStale: true }))).toBe("video");
});
