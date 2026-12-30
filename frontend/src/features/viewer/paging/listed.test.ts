import { beforeEach, expect, test, vi } from "vitest";

import type { StoreMedia } from "../../../api/types.gen";

const cache = new Map<number, StoreMedia>();
const missing = new Set<number>();
const reads: number[][] = [];
let refuse = false;
vi.mock("../../../queries/media/media", () => ({
  cachedMedia: (id: number) => cache.get(id),
  deleted: () => new Set<number>(),
  readMedia: async (ids: number[]) => {
    if (!ids.length) return;
    if (refuse) throw new Error("away");
    reads.push(ids);
    for (const id of ids) if (!missing.has(id)) cache.set(id, { id, kind: "image" } as StoreMedia);
  },
}));
const { createRoot, createSignal, flush } = await import("solid-js");
const { joined, stretch, useListed } = await import("./listed");

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const settle = async () => {
  await new Promise((done) => setTimeout(done));
  flush();
};
const idsOf = (list: ReturnType<typeof useListed>) => list.data!.pages[0]!.items!.map((m) => m.id);

beforeEach(() => {
  cache.clear();
  missing.clear();
  reads.length = 0;
  refuse = false;
});

test("a grown list keeps an open viewer's order", () => {
  expect(joined(undefined, [1, 2])).toEqual([1, 2]);
  expect(joined([5], [1, 5, 9])).toEqual([1, 5, 9]);
  // One found between those held joins the end, where it is still swiped to.
  expect(joined([1, 5], [1, 3, 5, 9])).toEqual([1, 5, 3, 9]);
  const was = [1, 2];
  expect(joined(was, [1, 2])).toBe(was);
  expect(joined(was, [])).toBe(was);
});

test("only an unbroken stretch around the opened item pages", () => {
  expect(stretch([1, 2, 3, 4, 5], new Set([1, 3, 4]), 3)).toEqual([2, 4]);
  expect(stretch([1, 2], new Set([1]), 2)).toEqual([1, 1]);
  expect(stretch([1], new Set([1]), 7)).toEqual([0, 0]);
});

test("a chat of hundreds is read outwards from the item opened, to both its ends", async () => {
  await createRoot(async (dispose) => {
    const list = useListed(() => upTo(450), 300);
    expect(list.isPending).toBe(true);
    await settle();
    expect(list.isPending).toBe(false);
    expect(list.place(300)).toBe("300 / 450");
    while (list.hasNextPage) {
      await list.fetchNextPage();
      flush();
    }
    while (list.hasPreviousPage) {
      await list.fetchPreviousPage!();
      flush();
    }
    expect(idsOf(list)).toEqual(upTo(450));
    expect(Math.max(...reads.map((ids) => ids.length))).toBeLessThanOrEqual(100);
    dispose();
  });
});

test("an item opens alone until its list is known, then takes its place and what finishes later", async () => {
  await createRoot(async (dispose) => {
    const [ids, setIds] = createSignal<number[] | undefined>(undefined);
    const list = useListed(ids, 2);
    await settle();
    expect(idsOf(list)).toEqual([2]);
    expect(list.place(2)).toBe("");
    setIds([1, 2, 3]);
    flush();
    expect([list.hasPreviousPage, list.hasNextPage]).toEqual([true, true]);
    await Promise.all([list.fetchNextPage(), list.fetchPreviousPage!()]);
    setIds([1, 2, 3, 4]);
    flush();
    await list.fetchNextPage();
    flush();
    expect(idsOf(list)).toEqual([1, 2, 3, 4]);
    expect(list.place(2)).toBe("2 / 4");
    dispose();
  });
});

test("one that is gone is passed over, and a failed read can be tried again", async () => {
  await createRoot(async (dispose) => {
    missing.add(2);
    const [ids, setIds] = createSignal([1, 2, 3]);
    const list = useListed(ids, 1);
    await settle();
    expect(idsOf(list)).toEqual([1, 3]);
    expect(list.place(3)).toBe("2 / 2");
    setIds([1, 2, 3, 4]);
    flush();
    refuse = true;
    await list.fetchNextPage();
    flush();
    expect([list.isFetchNextPageError, list.isFetchingNextPage]).toEqual([true, false]);
    refuse = false;
    await list.fetchNextPage();
    flush();
    expect(list.isFetchNextPageError).toBe(false);
    expect(idsOf(list)).toEqual([1, 3, 4]);
    dispose();
  });
});
