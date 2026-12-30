import { afterAll, expect, test, vi } from "vitest";

import type { LibraryEntry } from "../../../api/types.gen";

const request = vi.fn(async (_route: string, _input: { body?: LibraryEntry }) => ({}));
// Test files share their modules, so the next one must not load these mocks.
afterAll(() => void vi.resetModules());
vi.mock("../../../api/client", () => ({ api: { request }, StudioError: class extends Error {} }));
vi.mock("../../../data/library/library", () => ({ libraryKeys: {} }));
vi.mock("../../../queries/client", () => ({
  queryClient: { invalidateQueries: vi.fn() },
  shared: (use: unknown) => use,
}));
vi.mock("../../../queries/models", () => ({}));
vi.mock("../../../queries/settings", () => ({}));
vi.mock("../../../ui/dialogs/dialogs", () => ({
  confirmAction: (c: { run: () => void }) => c.run(),
}));
vi.mock("../../../ui/notices/toast", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), loading: vi.fn(), success: vi.fn() }),
}));

const { compareRecords, importRecords, readRecords } = await import("./import-records");

const record = (id: string, change: Partial<LibraryEntry> = {}): LibraryEntry => ({
  id,
  kind: "loras",
  name: id,
  description: "",
  data: { strength: 0.8, triggers: ["ink"] },
  uncensored: false,
  version: 3,
  ...change,
});
const file = (value: unknown) => new File([JSON.stringify(value)], "saved.json");

test("Import Record reads one record or an export of its kind", async () => {
  const [a, b] = [record("a"), record("b")];
  expect(await readRecords(file(a), "loras")).toEqual(a);
  expect(await readRecords(file({ entries: [a, b] }), "loras")).toEqual([a, b]);
  for (const other of [null, [], { entries: [a, record("c", { kind: "models" })] }])
    await expect(readRecords(file(other), "loras")).rejects.toThrow("isn't one of these records");
});

test("An import adds what is missing and leaves what is the same", () => {
  const held = [
    record("same", { data: { triggers: ["ink"], strength: 0.8 }, version: 7, installed: true }),
    record("changed", { version: 5 }),
  ];
  const changed = record("changed", { description: "Softer" });
  expect(compareRecords([record("new"), record("same"), changed], held)).toEqual({
    missing: [{ ...record("new"), version: 0 }],
    differing: [{ ...changed, version: 5 }],
  });
});

test("An import keeps a new record's review and never reviews one it changes", async () => {
  const reviewed = { by: "Admin", at: 1 };
  request.mockResolvedValueOnce({ entries: [record("replaced", { version: 5, reviewed })] });
  await importRecords("loras", [
    record("reviewed", { reviewed }),
    record("changed", { reviewed: { ...reviewed, changed: true } }),
    record("waiting"),
    record("replaced", { description: "Softer", reviewed }),
  ]);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(5));
  expect(request.mock.calls.slice(1).map(([, { body }]) => [body!.id, body!.review])).toEqual([
    ["reviewed", true],
    ["changed", false],
    ["waiting", false],
    ["replaced", false],
  ]);
});
