import { afterEach, expect, test, vi } from "vitest";

Object.assign(globalThis, { window: globalThis });
const { sent } = await import("../../../queries/client/sent.fixture");
const views = await import("./queries");

afterEach(() => vi.unstubAllGlobals());

test("a view is saved new, saved over itself and deleted by its own ID", async () => {
  const view = { filters: { kind: "image" }, name: "Gums" } as const;
  expect(await sent(views.useSaveView, view)).toEqual([["POST /api/gallery/views", view]]);
  expect(await sent(views.useSaveView, { id: "v", ...view })).toEqual([
    ["PUT /api/gallery/views/v", view],
  ]);
  expect(await sent(views.useDeleteView, "v")).toEqual([["DELETE /api/gallery/views/v"]]);
});
