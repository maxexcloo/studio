import { expect, test } from "vitest";

import { faultOf, originDetailOf, originOf } from "./origins";

test("only Fix This's repairs are named by it and their fault", () => {
  const fixed = { origin: "composer", originDetail: "Fix This · A bent pole · left side" };
  expect([originOf(fixed), originDetailOf(fixed)]).toEqual(["Fix This", "A bent pole · left side"]);
  expect(faultOf({ origin: "composer", originDetail: "Fix This" })).toBe("");
  expect(originOf({ origin: "composer" })).toBe("Composer");
  const chat = { origin: "chat", originDetail: "Fix This" };
  expect([originOf(chat), originDetailOf(chat)]).toEqual(["Chat", "Fix This"]);
});
