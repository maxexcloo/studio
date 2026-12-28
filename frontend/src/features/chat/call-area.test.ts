import { expect, it } from "vitest";

import { callArea } from "./call";

it("reads the part of a picture an edit keeps to, and none from any other call", () => {
  const area = { left: 1, top: 2, right: 30, bottom: 40 };
  expect(callArea("edit", JSON.stringify({ id: 7, change: "A hand", area }))).toEqual({
    id: 7,
    area,
    change: "A hand",
  });
  expect(callArea("edit", JSON.stringify({ id: 7, change: "Make it night" }))).toBeUndefined();
  expect(callArea("edit", JSON.stringify({ id: 7, area: { left: 1 } }))).toBeUndefined();
  expect(callArea("generate", JSON.stringify({ id: 7, area }))).toBeUndefined();
});
