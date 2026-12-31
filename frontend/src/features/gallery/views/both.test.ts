import { expect, test } from "vitest";

import type { StoreGalleryCounts } from "../../../api/types.gen";
import { withBoth } from "./both";

const counts = (n: number, best = false) =>
  ({ all: n, best, liked: n, review: n, uploads: n }) as StoreGalleryCounts;

test("Videos counts its audio in every view but Review, which deals none", () => {
  expect(withBoth(counts(4), counts(3, true))).toEqual({
    all: 7,
    best: true,
    liked: 7,
    review: 4,
    uploads: 7,
  });
});
