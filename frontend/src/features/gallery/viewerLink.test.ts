import { expect, test } from "vitest";

import { viewerPath, viewerPathId } from "./viewerLink.ts";

test("a viewer path reads back the ID it was made from", () => {
  const id = "4821";
  expect(viewerPathId(viewerPath({ id, type: "image" }))).toBe(id);
  expect(viewerPathId(viewerPath({ id, number: 12, type: "video" }))).toBe("12");
  expect(viewerPathId("/images")).toBe("");
});
