import { expect, test } from "vitest";

import type { ToolReaders } from "../../app/tools/readers";
import cards from "./tool-cards";

const links = (name: keyof typeof cards, value: Record<string, unknown>) =>
  (cards as ToolReaders)[name]!.links!(value, name);

test("a call opens the posts it looked at or read", () => {
  expect(
    links("reddit_look", { posts: [{ id: "abc123", title: "Coastal Light", subreddit: "pics" }] }),
  ).toEqual([{ label: "Coastal Light", href: "/browse/reddit/r/pics/comments/abc123" }]);
  expect(links("reddit", { post: { id: "xyz", title: "Dawn", subreddit: "art" } })).toEqual([
    { label: "Dawn", href: "/browse/reddit/r/art/comments/xyz" },
  ]);
});
