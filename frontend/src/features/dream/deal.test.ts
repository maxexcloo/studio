import { describe, expect, it } from "vitest";

import { deal } from "./deal";

const ids = (cards: { id: number }[]) => cards.map((c) => c.id);
const cards = (...list: number[]) => list.map((id) => ({ id, kind: "image" }));

describe("deal", () => {
  it("keeps the cards showing on top when newer ones arrive", () => {
    expect(ids(deal(cards(9, 8, 3, 2, 1), [], cards(3, 2, 1), { seed: 1 }))).toEqual([
      3,
      2,
      1,
      ...ids(deal(cards(9, 8), [], [], { seed: 1 })),
    ]);
  });

  it("puts cards Undo brought back on top, the latest first, even before a refetch has them", () => {
    expect(ids(deal(cards(3, 2), cards(5, 4), cards(3, 2), { seed: 1 }))).toEqual([5, 4, 3, 2]);
  });

  it("drops a showing card Studio no longer sends", () => {
    expect(ids(deal(cards(2, 1), [], cards(3, 2), { seed: 1 }))).toEqual([2, 1]);
    expect(ids(deal([], [], cards(3, 2), { seed: 1 }))).toEqual([]);
  });

  it("keeps a showing card that newer cards pushed out of Studio's list", () => {
    expect(ids(deal(cards(9, 8, 3), [], cards(3, 2), { seed: 1 }))).toEqual([
      3,
      2,
      ...ids(deal(cards(9, 8), [], [], { seed: 1 })),
    ]);
  });

  it("steps back through verdict, verdict, undo, undo to the order it started in", () => {
    // What Studio sends as each verdict saves or each Undo reverts, beside what the deck holds off
    // and brings back, as `DreamDeck` passes them.
    const order = (sent: number[], revived: number[], off: number[], showing: number[]) =>
      ids(
        deal(cards(...sent), cards(...revived), cards(...showing), { seed: 1 }).filter(
          (c) => !off.includes(c.id),
        ),
      );
    const start = order([1, 2, 3, 4], [], [], []);
    const [a, b, c, d] = start;
    // Judged the first, then the second, before Studio's list catches up.
    expect(order([1, 2, 3, 4], [], [a, b], start.slice(0, 3))).toEqual([c, d]);
    // Undo brings back the second though the refetched list has neither yet.
    expect(order([c, d], [b], [a], [c, d])).toEqual([b, c, d]);
    // Undo again brings back the first on top of the second.
    expect(order([b, c, d], [a, b], [], [b, c, d])).toEqual(start);
  });

  it("shuffles the rest out of Studio's order, the same way for one seed", () => {
    const sent = cards(...Array.from({ length: 20 }, (_, i) => 20 - i));
    const once = ids(deal(sent, [], [], { seed: 7 }));
    expect(ids(deal(sent, [], [], { seed: 7 }))).toEqual(once);
    expect(once).not.toEqual(ids(sent));
    expect(ids(deal(sent, [], [], { seed: 8 }))).not.toEqual(once);
  });

  it("spreads images and videos evenly", () => {
    const sent = [
      ...Array.from({ length: 6 }, (_, i) => ({ id: i + 1, kind: "image" })),
      ...Array.from({ length: 3 }, (_, i) => ({ id: i + 11, kind: "video" })),
    ];
    const kinds = deal(sent, [], [], { seed: 3 }).map((c) => c.kind);
    expect(kinds).toEqual([
      "image",
      "video",
      "image",
      "image",
      "video",
      "image",
      "image",
      "video",
      "image",
    ]);
  });

  it("keeps Studio's order without a seed, and oldest first keeps a card pushed out at the new end", () => {
    expect(ids(deal(cards(9, 8, 3), [], [], {}))).toEqual([9, 8, 3]);
    expect(ids(deal(cards(1, 2), [], cards(5, 1), { oldestFirst: true }))).toEqual([5, 1, 2]);
    expect(ids(deal(cards(1, 2), [], cards(0, 1), { oldestFirst: true }))).toEqual([1, 2]);
  });
});
