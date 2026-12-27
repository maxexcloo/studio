import { expect, test } from "vitest";

import { batched } from "./batch";

test("IDs asked for in one turn are read once, in hundreds, and a failure reaches every asker", async () => {
  const reads: string[][] = [];
  const request = batched(async (ids) => {
    if (ids.includes("0")) throw new Error("refused");
    reads.push(ids);
  });
  const ids = Array.from({ length: 150 }, (_, i) => i + 1);
  await Promise.all([request(ids), request([1, 2, 151])]);
  expect(reads.map((r) => r.length)).toEqual([100, 51]);
  const failed = await Promise.allSettled([request([0]), request([5])]);
  expect(failed.map((f) => f.status)).toEqual(["rejected", "rejected"]);
  await request([7]);
  expect(reads.at(-1)).toEqual(["7"]);
});
