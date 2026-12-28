import { expect, test } from "vitest";

import { wordDiff } from "./word-diff";

const side = (parts: ReturnType<typeof wordDiff>, gone: "add" | "del") =>
  parts
    .filter((p) => p.op !== gone)
    .map((p) => p.text)
    .join("");

test("a diff holds both texts whole and marks only what changed", () => {
  for (const [a, b] of [
    ["a fox at dusk", "a red fox at dusk"],
    ["a fox", "a fox"],
    ["", "a fox"],
    ["a a a", "a a"],
    ["one two three", "three two one"],
  ] as const) {
    const parts = wordDiff(a, b);
    expect(side(parts, "add")).toBe(a);
    expect(side(parts, "del")).toBe(b);
  }
  const added = wordDiff("a fox at dusk", "a red fox at dusk").filter((p) => p.op === "add");
  expect(added.map((p) => p.text.trim()).filter(Boolean)).toEqual(["red"]);
});

test("texts too long to compare word by word read as replaced between their shared ends", () => {
  const long = (word: string) => Array.from({ length: 3000 }, (_, i) => `${word}${i}`).join(" ");
  const a = `start ${long("a")} end`,
    b = `start ${long("b")} end`;
  const parts = wordDiff(a, b);
  expect(side(parts, "add")).toBe(a);
  expect(side(parts, "del")).toBe(b);
  expect(parts.filter((p) => p.op !== "same")).toHaveLength(2);
});
