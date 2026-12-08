import { expect, test } from "vitest";

import { itemTitle } from "./itemLabels";

test("an untitled upload is named by its caption's first phrase", () => {
  const upload = { caption: "An elderly man sits on a park bench, wearing a cap.", prompt: "" };
  expect(itemTitle({ ...upload, title: "" })).toBe("An elderly man sits on a park bench");
  expect(itemTitle({ ...upload, title: "Grandad" })).toBe("Grandad");
  expect(itemTitle({ caption: "", prompt: "", title: "" })).toBe("Untitled");
});
