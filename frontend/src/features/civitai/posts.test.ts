import { expect, test } from "vitest";

import type { CivitaiPost } from "../../api/types.gen";
import { noticesOf, postOf, postsWith } from "./posts";

const post = (id: number, media: number[], url?: string): CivitaiPost => ({
  createdAt: 1,
  id,
  media,
  state: url ? "draft" : "failed",
  url,
});

test("a selection finds the newest post of exactly its items, in any order", () => {
  const posts = [post(3, [1, 2], "a"), post(2, [2, 1], "b"), post(1, [1], "c")];
  expect(postOf(posts, [2, 1])?.id).toBe(3);
  expect(postOf(posts, [1])?.id).toBe(1);
  expect(postOf(posts, [2])).toBeUndefined();
});

test("an item's posts are those on Civitai", () => {
  expect(postsWith([post(2, [1]), post(1, [1, 2], "a")], 1).map((p) => p.id)).toEqual([1]);
});

test("notices count the items they are about, and leave out what there is none of", () => {
  expect(noticesOf({ hidden: [1], imported: [], references: [1] }, 1)).toEqual([
    "This is hidden in your gallery.",
    "This is made from a reference or character, so it may show someone.",
  ]);
  expect(noticesOf({ hidden: [1], imported: [2, 3], references: null }, 4)).toEqual([
    "1 is hidden in your gallery.",
    "2 are imported, so they may be someone else's work.",
  ]);
});
