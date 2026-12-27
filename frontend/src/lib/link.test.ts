import { expect, test } from "vitest";

import { appPath } from "./link.ts";

test("only an address within this app is followed", () => {
  const within = (to?: string) => appPath(to, "https://studio.example");
  for (const to of ["/", "/images/12", "/browse/reddit/r/pics/top?t=week&show=images#top"])
    expect(within(to)).toBe(to);
  for (const to of [
    undefined,
    "",
    "images",
    "https://other.example/",
    "//other.example/",
    "/\\other.example/",
    "/\t/other.example/",
    "//[",
  ])
    expect(within(to)).toBeUndefined();
});
