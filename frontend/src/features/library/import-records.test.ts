import { expect, test, vi } from "vitest";

import type { LibraryEntry } from "../../api/types.gen";

vi.mock("../../api/client", () => ({ api: {} }));
vi.mock("../../data/cache/library", () => ({ libraryKeys: {} }));
vi.mock("../../queries/client", () => ({ queryClient: {} }));

const { compareRecords, readRecords } = await import("./import-records");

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
