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

  it("steps back through verdict, verdict, undo, undo to the order it started in", () => {
    // What Studio sends as each verdict saves or each Undo reverts, beside what the deck holds off
    // and brings back, as `DreamDeck` passes them.
    const order = (sent: number[], revived: number[], off: number[], showing: number[]) =>
      ids(deal(cards(...sent), cards(...revived), showing).filter((c) => !off.includes(c.id)));
    const start = order([1, 2, 3, 4], [], [], []);
    expect(start).toEqual([1, 2, 3, 4]);
    // Judged 1, then 2, before Studio's list catches up.
    expect(order([1, 2, 3, 4], [], [1, 2], start.slice(0, 3))).toEqual([3, 4]);
    // Undo brings back 2 though the refetched list has neither yet.
    expect(order([3, 4], [2], [1], [3, 4])).toEqual([2, 3, 4]);
    // Undo again brings back 1 on top of 2.
    expect(order([2, 3, 4], [1, 2], [], [2, 3, 4])).toEqual([1, 2, 3, 4]);
  });
});
