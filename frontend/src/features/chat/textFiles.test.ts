import { expect, test } from "vitest";

import { fenced, isText } from "./textFiles.ts";

test("a text file becomes a fenced block under its name, in its language", () => {
  expect(fenced("plan.md", "# Shots\n")).toBe("plan.md:\n```md\n# Shots\n```");
  expect(fenced("notes", "a")).toBe("notes:\n```\na\n```");
});

test("a fence stays longer than any fence inside the file", () => {
  expect(fenced("README.MD", "```sh\nls\n```")).toBe("README.MD:\n````md\n```sh\nls\n```\n````");
});

test("binary files aren't text", () => {
  expect(isText("plain words")).toBe(true);
  expect(isText("%PDF-1.7\u0000")).toBe(false);
  expect(isText("��")).toBe(false);
});
