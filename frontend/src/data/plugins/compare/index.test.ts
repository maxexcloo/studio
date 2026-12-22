import { InfiniteQueryObserver, QueryClient } from "@tanstack/query-core";
import { expect, test, vi } from "vitest";

import type { StoreJob, StoreMedia } from "../../../api/types.gen.ts";
import compare from "./index.ts";
import { type Comparison, compareKeys } from "./queries.ts";

const comparison = (id: number, jobId: number) =>
  ({ id, variants: [{ jobId }] }) as unknown as Comparison;

test("a finished job refreshes only the comparisons that hold it", () => {
  const client = new QueryClient();
  client.setQueryData(compareKeys.comparison(1), comparison(1, 10));
  client.setQueryData(compareKeys.comparison(2), comparison(2, 20));
  client.setQueryData(compareKeys.list({}), {
    pageParams: [undefined],
    pages: [{ comparisons: [comparison(1, 10)], nextCursor: "" }],
  });
  compare.events["job.done"]({ id: 10 } as StoreJob, client);
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  expect(stale(compareKeys.comparison(1))).toBe(true);
  expect(stale(compareKeys.list({}))).toBe(true);
  expect(stale(compareKeys.comparison(2))).toBe(false);
});

test("deleted media refreshes only the comparisons that show it", () => {
  const client = new QueryClient();
  const shows = (id: number, mediaId: number) =>
    ({ id, variants: [{ media: [{ id: mediaId }] }] }) as unknown as Comparison;
  client.setQueryData(compareKeys.comparison(1), shows(1, 30));
  client.setQueryData(compareKeys.comparison(2), shows(2, 40));
  compare.events["media.deleted"]({ id: 30 } as StoreMedia, client);
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  expect(stale(compareKeys.comparison(1))).toBe(true);
  expect(stale(compareKeys.comparison(2))).toBe(false);
});

test("a change during a list's first load reads the list again", async () => {
  const client = new QueryClient();
  const answers = [[comparison(1, 10)], []];
  let reads = 0;
  const first = Promise.withResolvers<void>();
  const observer = new InfiniteQueryObserver(client, {
    getNextPageParam: () => undefined,
    initialPageParam: undefined,
    queryFn: async () => {
      const comparisons = answers[reads++];
      if (reads === 1) await first.promise;
      return { comparisons, nextCursor: "" };
    },
    queryKey: compareKeys.list({ archived: "true" }),
  });
  const stop = observer.subscribe(() => {});
  compare.events["compare.changed"](undefined as never, client);
  first.resolve();
  await vi.waitFor(() =>
    expect(observer.getCurrentResult().data?.pages[0]?.comparisons).toEqual([]),
  );
  stop();
});
