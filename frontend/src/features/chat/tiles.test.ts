import { expect, test } from "vitest";

import { columnsFor, placed } from "./tiles";

const share = (value: string) => Number.parseFloat(value);

test("a card's columns leave the fewest gaps, two on a phone", () => {
  expect([2, 3, 4, 5, 6, 8, 9].map((n) => columnsFor(n, true))).toEqual([2, 3, 4, 3, 3, 4, 3]);
  expect([2, 3, 8].map((n) => columnsFor(n, false))).toEqual([2, 2, 2]);
});

test("tiles fill the card's width at their own shapes", () => {
  const { boxes, height, width } = placed([1, 1, 1, 1], { large: true, even: false, gap: 6 });
  expect(width).toBe("100vw");
  const last = boxes.at(-1)!;
  expect(share(last.left) + share(last.width)).toBeCloseTo(100, 1);
  expect(share(height)).toBeCloseTo(share(last.height), 1);
  const [tall] = placed([0.5, 2], { large: true, even: false, gap: 6 }).boxes;
  expect(share(tall!.height) / share(tall!.width)).toBeCloseTo(2, 1);
});

test("a last tile alone on a phone takes the row, and two tall ones keep their card narrow", () => {
  const { boxes } = placed([1, 1, 1], { large: false, even: false, gap: 6 });
  expect(share(boxes[2]!.width)).toBeCloseTo(100, 1);
  expect(share(placed([0.6, 0.6], { large: true, even: false, gap: 6 }).width)).toBeLessThan(700);
});

test("Grid makes even squares of every shape", () => {
  for (const box of placed([0.6, 1.8, 1], { large: true, even: true, gap: 6 }).boxes)
    expect(share(box.width)).toBeCloseTo(share(box.height), 0);
});
