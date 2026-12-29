import { expect, test } from "vitest";

import { faultOf, originDetailOf, originOf } from "../../app/origins";
import { softness } from "./softness";

test("a repair's edge suits the picture it reads", () => {
  expect(softness({ width: 64, height: 48 })).toBe(1);
  expect(softness({ width: 1536, height: 1024 })).toBe(15);
  expect(softness({ width: 1024, height: 1024, upscaleWidth: 2048 })).toBe(31);
  expect(softness({ width: 8000, height: 6000 })).toBe(64);
});

test("only Fix This's repairs are named by it and their fault", () => {
  const fixed = { origin: "composer", originDetail: "Fix This · A bent pole · left side" };
  expect([originOf(fixed), originDetailOf(fixed)]).toEqual(["Fix This", "A bent pole · left side"]);
  expect(faultOf({ origin: "composer", originDetail: "Fix This" })).toBe("");
  expect(originOf({ origin: "composer" })).toBe("Composer");
  const chat = { origin: "chat", originDetail: "Fix This" };
  expect([originOf(chat), originDetailOf(chat)]).toEqual(["Chat", "Fix This"]);
});
