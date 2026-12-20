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
