import { expect, test } from "vitest";

import { hasView, linkTarget } from "./link";

test("a gallery link opens a view, or the plain list narrowed to a thread or a reply's results", () => {
  const has = (view: string) => hasView(view, "image", (id) => id === "compare");
  expect(linkTarget("?view=runs", has)).toEqual({ view: "runs", narrowing: {} });
  expect(linkTarget("?view=collection:7", has)).toEqual({ view: "collection:7", narrowing: {} });
  expect(linkTarget("?view=collection:QX7", has)).toEqual({
    view: "collection:QX7",
    narrowing: {},
  });
  expect(linkTarget("?view=comparisons", has)).toEqual({ view: "comparisons", narrowing: {} });
  // A view the menu would not offer: unknown, or its plugin is off.
  expect(linkTarget("?view=elsewhere", has)).toBeUndefined();
  expect(linkTarget("?view=dream", has)).toBeUndefined();
  expect(linkTarget("?ids=1,2", has)).toEqual({ view: "all", narrowing: { ids: "1,2" } });
  expect(linkTarget("?origin=chat&origin-ref=c1&title=Harbour%20Light", has)).toEqual({
    view: "all",
    narrowing: { thread: { origin: ["chat"], ref: "c1", title: "Harbour Light" } },
  });
  expect(linkTarget("?origin=chat&origin-ref=c1&set=4", has)).toEqual({
    view: "all",
    narrowing: {
      thread: { origin: ["chat"], ref: "c1", title: undefined },
      set: { id: 4, title: "" },
    },
  });
  expect(linkTarget("", has)).toBeUndefined();
});
