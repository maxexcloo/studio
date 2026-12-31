import { beforeEach, expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", { addEventListener() {}, visibilityState: "visible" });
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });

const { patchCached } = await import("./settings");
const { queryClient } = await import("../client/client");

const key = ["patched"];
const held = () => queryClient.getQueryData(key);
const change = (next: object) =>
  queryClient.setQueryData(key, (was: object | undefined) => ({ ...was, ...next }));

beforeEach(() => queryClient.removeQueries({ queryKey: key }));

test("a refused change to a value that is an object is put back", () => {
  queryClient.setQueryData(key, { a: { at: 1 }, b: { at: 1 } });
  const { rollBack } = patchCached<object>(key, (reads) => ({ ...reads, a: { at: 5 } }));
  expect(held()).toEqual({ a: { at: 5 }, b: { at: 1 } });
  // Another chat was read meanwhile, and stays read.
  change({ b: { at: 7 } });
  rollBack();
  expect(held()).toEqual({ a: { at: 1 }, b: { at: 7 } });
});

test("a refused change goes back though what it is in has changed, and what it added goes", () => {
  type Thread = { conversation: Record<string, unknown>; messages: string[] };
  queryClient.setQueryData(key, { conversation: { title: "Pier", at: 1 }, messages: ["one"] });
  const { rollBack } = patchCached<Thread>(key, (thread) => ({
    ...thread,
    conversation: { ...thread.conversation, title: "Quay", pinned: true },
  }));
  change({
    conversation: { title: "Quay", pinned: true, at: 2 },
    messages: ["one", "two"],
  });
  rollBack();
  expect(held()).toEqual({ conversation: { title: "Pier", at: 2 }, messages: ["one", "two"] });
});

test("a refused change leaves what has replaced it", () => {
  queryClient.setQueryData(key, { a: { at: 1 } });
  const { rollBack } = patchCached<object>(key, () => ({ a: { at: 5 } }));
  change({ a: { at: 9 } });
  rollBack();
  expect(held()).toEqual({ a: { at: 9 } });
});

test("a refused change to one row leaves another's, sent since, as it is", () => {
  type Row = { key: string; value: boolean };
  const set = (name: string) =>
    patchCached<Row[]>(key, (rows) =>
      rows.map((row) => (row.key === name ? { ...row, value: true } : row)),
    );
  queryClient.setQueryData(key, [
    { key: "a", value: false },
    { key: "b", value: false },
  ]);
  const { rollBack } = set("a");
  set("b");
  rollBack();
  expect(held()).toEqual([
    { key: "a", value: false },
    { key: "b", value: true },
  ]);
});

test("a refused order goes back, but never leaves out or repeats a row changed meanwhile", () => {
  const [one, two] = [{ id: 1 }, { id: 2 }];
  const swap = () => patchCached<object[]>(key, (rows) => rows.toReversed());
  queryClient.setQueryData(key, [one, two]);
  swap().rollBack();
  expect(held()).toEqual([one, two]);
  const { rollBack } = swap();
  queryClient.setQueryData(key, [two, { id: 1, title: "Pier" }]);
  rollBack();
  expect(held()).toEqual([two, { id: 1, title: "Pier" }]);
});
