import { createRoot, flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

import type { LibraryEntry } from "../../api/types.gen";

const request = vi.fn(
  async (
    _route: string,
    _input: { body: LibraryEntry; query?: { after?: string } },
  ): Promise<object> => ({}),
);
vi.mock("../../api/client", () => ({ api: { request }, StudioError: class extends Error {} }));
vi.mock("../account/settings", () => ({}));
vi.mock("../models/models", () => ({}));
Object.assign(globalThis, { window: globalThis });
const { within } = await import("../client/within.fixture");
const { queryClient } = await import("../client/client");
const { saveItem, useLibraryItems } = await import("./library");

const record = (reviewed?: LibraryEntry["reviewed"]) =>
  ({ kind: "loras", id: "ink", name: "Ink", version: 2, reviewed }) as LibraryEntry;
const sent = async (item: LibraryEntry) => {
  await saveItem(item);
  return request.mock.lastCall![1].body.review;
};
// In braces, as Vitest calls what this returns once the test ends.
beforeEach(() => {
  request.mockClear();
});

test("a save outside the editor keeps a reviewed record reviewed", async () => {
  expect(await sent(record({ by: "Admin", at: 1 }))).toBe(true);
});

test("a save never reviews a record that waits for it", async () => {
  expect(await sent(record())).toBe(false);
  expect(await sent(record({ by: "Admin", at: 1, changed: true }))).toBe(false);
});

test("a save that says whether it reviews is taken at its word", async () => {
  expect(await sent({ ...record(), review: true })).toBe(true);
  expect(await sent({ ...record({ by: "Admin", at: 1 }), review: false })).toBe(false);
});

/** The pages a reader of a kind's records asks for, by where each starts, and the IDs it then holds. */
async function readsOf(kind: "guides" | "styles", page: (after?: string) => object) {
  request.mockImplementation(async (_route, { query }) =>
    // One asked for endlessly would never let the test end.
    request.mock.calls.length > 9 ? new Promise(() => {}) : page(query?.after),
  );
  const { dispose, list } = createRoot((dispose) => ({
    dispose,
    list: within(() => useLibraryItems(() => kind)),
  }));
  for (let turn = 0; turn < 40; turn++) {
    await new Promise((done) => setTimeout(done));
    flush();
  }
  const ids = list.data?.map((e) => e.id);
  dispose();
  queryClient.clear();
  return { asked: request.mock.calls.map(([, { query }]) => query?.after), ids };
}

test("a kind's records are read to the end, a page at a time", async () => {
  const pages: Record<string, object> = {
    "": { items: [{ id: "a" }], nextCursor: "a" },
    a: { items: [{ id: "b" }], nextCursor: "b" },
    b: { items: [{ id: "c" }] },
  };
  expect(await readsOf("guides", (after = "") => pages[after]!)).toEqual({
    asked: [undefined, "a", "b"],
    ids: ["a", "b", "c"],
  });
});

test("a page that fails is asked for once, and the records before it stay", async () => {
  const read = await readsOf("styles", (after) => {
    if (after) throw new Error("Studio can't answer");
    return { items: [{ id: "a" }], nextCursor: "a" };
  });
  expect(read).toEqual({ asked: [undefined, "a"], ids: ["a"] });
});
