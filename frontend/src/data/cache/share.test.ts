import { expect, test } from "vitest";

import { share } from "./share.ts";

const row = (id: number, tags: string[] = []) => ({ id, tags });

test("an equal answer keeps the last one, and a changed one only its unchanged records", () => {
  const last = [row(1), row(2, ["dusk"])];
  expect(share(last, structuredClone(last))).toBe(last);
  const next = share(last, [row(3), row(1), row(2, ["dawn"])]) as typeof last;
  expect(next).toEqual([row(3), row(1), row(2, ["dawn"])]);
  expect(next[1]).toBe(last[0]);
});

test("no two records, and no two queries, come to hold one object", () => {
  const added = row(3, ["new"]);
  const next = share([row(1), row(2)], [added, row(1), row(2)]) as (typeof added)[];
  expect(new Set(next.map((each) => each.tags)).size).toBe(3);
  expect(next[0]).not.toBe(added);
  expect(next[0]!.tags).not.toBe(added.tags);
});

test("a record already shared from a cached one is kept without reading either again", () => {
  let reads = 0;
  const tags = ["dusk"];
  const cached = {
    id: 1,
    get tags() {
      reads++;
      return tags;
    },
  };
  const held = share([], [cached]) as (typeof cached)[];
  reads = 0;
  const next = share(held, [cached, row(2)]) as (typeof cached)[];
  expect(next[0]).toBe(held[0]);
  expect(reads).toBe(0);
  // A changed record is still read and replaces the one held.
  expect(share(next, [row(1, ["dawn"]), row(2)])).toEqual([row(1, ["dawn"]), row(2)]);
});
