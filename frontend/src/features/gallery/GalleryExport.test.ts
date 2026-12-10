import { expect, test } from "vitest";

import { exportHref } from "./GalleryExport";

test("Export Gallery asks for the view's filter, in any order, with upscales as shown", () => {
  const href = new URL(
    exportHref({ kind: "image", q: "pebble", tag: ["shore"], sort: "starred", seed: "7" }, true),
    "http://studio",
  );
  expect(href.pathname).toBe("/api/gallery/export");
  expect([...href.searchParams]).toEqual([
    ["kind", "image"],
    ["q", "pebble"],
    ["tag", "shore"],
    ["upscaled", "true"],
  ]);
  expect(exportHref({ kind: "video" }, false)).toBe("/api/gallery/export?kind=video");
});
