import { expect, test } from "vitest";

import { followedPage, lanesOf, nextLanes } from "./following";

type Item = { id: string; n: number };

/** Creators' own listings, highest first, two to a page. */
const reader = (made: Record<string, number[]>) => {
  const asked: string[] = [];
  const read = (creator: string, at: { cursor?: string }) => {
    const start = Number(at.cursor ?? 0);
    asked.push(`${creator} ${start}`);
    return Promise.resolve({
      items: made[creator]!.slice(start, start + 2).map((n) => ({ id: `${creator}${n}`, n })),
      hasNext: start + 2 < made[creator]!.length,
      nextCursor: String(start + 2),
    });
  };
  return { asked, read };
};
const order = (i: Item) => i.n;

test("creators' listings join in one order, page after page", async () => {
  // Enough from wren for several pages, with the others' falling between and after them.
  const wren = Array.from({ length: 120 }, (_, i) => 1000 - i * 5);
  const { read } = reader({ wren, heron: [998, 703, 702, 1], egret: [], finch: [400] });
  const all: number[] = [];
  type Lanes = ReturnType<typeof lanesOf<Item>>;
  let lanes: Lanes | undefined = lanesOf<Item>(["wren", "heron", "egret", "finch"]);
  let pages = 0;
  while (lanes) {
    const page: Awaited<ReturnType<typeof followedPage<Item>>> = await followedPage(
      lanes,
      read,
      order,
    );
    all.push(...page.items.map((i) => i.n));
    lanes = nextLanes(page);
    pages++;
  }
  expect(pages).toBeGreaterThan(1);
  expect(all).toEqual([...wren, 998, 703, 702, 1, 400].sort((a, b) => b - a));
});

test("only a creator who has run out is asked for more", async () => {
  const wren = Array.from({ length: 100 }, (_, i) => 1000 - i);
  const { asked, read } = reader({ wren, heron: [10, 9, 8, 7] });
  await followedPage(lanesOf<Item>(["wren", "heron"]), read, order);
  expect(asked.filter((a) => a.startsWith("heron"))).toEqual(["heron 0"]);
});

test("a creator whose pages come back empty doesn't hold the listing up for good", async () => {
  let asked = 0;
  const page = await followedPage(
    lanesOf<Item>(["wren"]),
    () => (asked++, Promise.resolve({ items: null, hasNext: true, nextCursor: "on" })),
    order,
  );
  expect(asked).toBeLessThan(10);
  expect(page.items).toEqual([]);
  expect(nextLanes(page)).toHaveLength(1);
});
