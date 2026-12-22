import { expect, test } from "vitest";

import { linkTarget } from "./link";

test("a gallery link opens a view, or the plain list narrowed to a thread or a reply's results", () => {
  expect(linkTarget("?view=runs")).toEqual({ view: "runs", narrowing: {} });
  expect(linkTarget("?view=collection:7")).toEqual({ view: "collection:7", narrowing: {} });
  expect(linkTarget("?view=elsewhere")).toBeUndefined();
  expect(linkTarget("?ids=1,2")).toEqual({ view: "all", narrowing: { ids: "1,2" } });
  expect(linkTarget("?origin=chat&origin-ref=c1&title=Harbour%20Light")).toEqual({
    view: "all",
    narrowing: { thread: { origin: ["chat"], ref: "c1", title: "Harbour Light" } },
  });
  expect(linkTarget("")).toBeUndefined();
});
