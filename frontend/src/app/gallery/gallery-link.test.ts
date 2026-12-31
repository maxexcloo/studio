import { expect, test } from "vitest";

import { hasView, linkTarget } from "./gallery-link";

test("a gallery link opens a view, or the plain list narrowed to a thread or a reply's results", () => {
  const has = (view: string) => hasView(view, "image", "", (id) => id === "compare");
  expect(linkTarget("?view=runs", has)).toEqual({ view: "runs", narrowing: {} });
  expect(linkTarget("?view=disliked", has)).toEqual({ view: "disliked", narrowing: {} });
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
  // Review takes a thread's narrowing where the gallery has it.
  const chat = { narrowing: { thread: { origin: ["chat"], ref: "c1", title: undefined } } };
  expect(linkTarget("?origin=chat&origin-ref=c1&view=review", has)).toEqual({
    view: "review",
    ...chat,
  });
  expect(linkTarget("?origin=chat&origin-ref=c1&view=review", () => false)).toEqual({
    view: "all",
    ...chat,
  });
  expect(linkTarget("", has)).toBeUndefined();
});

test("imported and review views follow enabled plugins and audio rules", () => {
  const only =
    (...plugins: string[]) =>
    (id: string) =>
      plugins.includes(id);
  expect(hasView("review", "image", "", only())).toBe(true);
  expect(hasView("review", "video", "", only())).toBe(true);
  expect(hasView("review", "video", "audio", only())).toBe(false);
  expect(hasView("imported", "image", "", only())).toBe(true);
  expect(hasView("uploads", "image", "", only())).toBe(false);
  expect(hasView("civitai", "image", "", only())).toBe(false);
  expect(hasView("reddit", "image", "", only())).toBe(false);
  expect(hasView("uploads", "image", "", only("civitai"))).toBe(true);
  expect(hasView("civitai", "image", "", only("civitai"))).toBe(true);
  expect(hasView("reddit", "image", "", only("civitai"))).toBe(false);
  expect(hasView("imported", "video", "audio", only())).toBe(true);
  expect(hasView("uploads", "video", "audio", only())).toBe(true);
  expect(hasView("uploads", "video", "audio", only("civitai", "reddit"))).toBe(true);
  expect(hasView("civitai", "video", "audio", only("civitai", "reddit"))).toBe(false);
  expect(hasView("reddit", "video", "audio", only("civitai", "reddit"))).toBe(false);
});
