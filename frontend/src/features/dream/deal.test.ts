import { describe, expect, it } from "vitest";

import { deal } from "./deal";

const ids = (cards: { id: number }[]) => cards.map((c) => c.id);
const cards = (...list: number[]) => list.map((id) => ({ id }));
const none = new Set<number>();

describe("deal", () => {
  it("keeps the cards showing on top when newer ones arrive", () => {
    expect(ids(deal(cards(9, 8, 3, 2, 1), [], cards(3, 2, 1), "newest", none))).toEqual([
      3, 2, 1, 9, 8,
    ]);
  });

  it("puts cards Undo brought back on top, the latest first, even before a refetch has them", () => {
    expect(ids(deal(cards(3, 2), cards(5, 4), cards(3, 2), "newest", none))).toEqual([5, 4, 3, 2]);
  });

  it("drops a showing card Studio no longer sends", () => {
    expect(ids(deal(cards(2, 1), [], cards(3, 2), "newest", none))).toEqual([2, 1]);
    expect(ids(deal([], [], cards(3, 2), "newest", none))).toEqual([]);
  });

  it("keeps a showing card that cards pushed out of Studio's list", () => {
    expect(ids(deal(cards(9, 8, 3), [], cards(3, 2), "newest", none))).toEqual([3, 2, 9, 8]);
    expect(ids(deal(cards(1, 2), [], cards(5, 1), "oldest", none))).toEqual([5, 1, 2]);
    expect(ids(deal(cards(1, 2), [], cards(0, 1), "oldest", none))).toEqual([1, 2]);
  });

  it("keeps a mixed deck's showing cards across a fresh draw until they are gone", () => {
    expect(ids(deal(cards(7, 1), [], cards(4, 1), "mixed", none))).toEqual([4, 1, 7]);
    expect(ids(deal(cards(7, 1), [], cards(4, 1), "mixed", new Set([4])))).toEqual([1, 7]);
  });

  it("steps back through verdict, verdict, undo, undo to the order it started in", () => {
    // What Studio sends as each verdict saves or each Undo reverts, beside what the deck holds off
    // and brings back, as `DreamDeck` passes them.
    const order = (sent: number[], revived: number[], off: number[], showing: number[]) =>
      ids(
        deal(cards(...sent), cards(...revived), cards(...showing), "mixed", none).filter(
          (c) => !off.includes(c.id),
        ),
      );
    const start = order([4, 3, 2, 1], [], [], []);
    const [a, b, c, d] = start;
    expect(order([a, b, c, d], [], [a, b], start.slice(0, 3))).toEqual([c, d]);
    expect(order([c, d], [b], [a], [c, d])).toEqual([b, c, d]);
    expect(order([b, c, d], [a, b], [], [b, c, d])).toEqual(start);
  });
});
