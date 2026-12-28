import { afterAll, beforeEach, expect, test, vi } from "vitest";

import type { LibraryEntry } from "../api/types.gen";

const request = vi.fn(async (_route: string, _input: { body: LibraryEntry }) => ({}));
// Test files share their modules, so the next one must not load these mocks.
afterAll(() => void vi.resetModules());
vi.mock("../api/client", () => ({ api: { request }, StudioError: class extends Error {} }));
vi.mock("./settings", () => ({}));
vi.mock("./models", () => ({}));
const { saveItem } = await import("./library");

const record = (reviewed?: LibraryEntry["reviewed"]) =>
  ({ kind: "loras", id: "ink", name: "Ink", version: 2, reviewed }) as LibraryEntry;
const sent = async (item: LibraryEntry) => {
  await saveItem(item);
  return request.mock.lastCall![1].body.review;
};
beforeEach(() => request.mockClear());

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
