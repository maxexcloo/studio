import { describe, expect, it } from "vitest";

import { deal } from "./deal";

const ids = (cards: { id: number }[]) => cards.map((c) => c.id);
const cards = (...list: number[]) => list.map((id) => ({ id }));

describe("deal", () => {
  it("keeps the cards showing on top when newer ones arrive", () => {
    expect(ids(deal(cards(9, 8, 3, 2, 1), [], [3, 2, 1]))).toEqual([3, 2, 1, 9, 8]);
  });

  it("puts cards Undo brought back on top, the latest first, even before a refetch has them", () => {
    expect(ids(deal(cards(3, 2), cards(5, 4), [3, 2]))).toEqual([5, 4, 3, 2]);
  });

  it("drops a showing card Studio no longer sends", () => {
    expect(ids(deal(cards(2, 1), [], [3, 2]))).toEqual([2, 1]);
  });
});
