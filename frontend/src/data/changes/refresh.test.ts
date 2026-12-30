import { InfiniteQueryObserver, QueryClient, QueryObserver } from "@tanstack/query-core";
import { expect, test, vi } from "vitest";

import { StudioError } from "../../api/client.ts";
import type { StoreMedia } from "../../api/types.gen.ts";
import {
  type Pages,
  queriesUnder,
  refetchVisible,
  refreshSoon,
  setQueryVisibility,
} from "../cache/lists.ts";
import { keys, type MediaFilter, queries } from "../cache/queries.ts";
import { settingsKeys } from "../cache/settings.ts";
import { ids, job, media, pages, queueState } from "../items/fixtures.ts";
import { assistantQueries } from "../prompts/assistant.ts";
import { applyEvent } from "./events.ts";

test("a gallery purge removes each item", () => {
  const client = new QueryClient();
  for (const id of [8, 9]) client.setQueryData(keys.item(id), media(id));
  applyEvent(client, { payload: { ids: [8, 9] }, type: "gallery.purged" });
  expect(client.getQueryData(keys.item(8))).toBeUndefined();
  expect(client.getQueryData(keys.item(9))).toBeUndefined();
});

test("a job changing state refreshes the models' live state", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  client.setQueryData(keys.models, []);
  applyEvent(client, { payload: job(4), type: "job.queued" });
  vi.advanceTimersByTime(500).useRealTimers();
  expect(client.getQueryState(keys.models)?.isInvalidated).toBe(true);
});

test("a job starting refreshes the models and counts, not usage", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const stale = [keys.models, keys.queue, settingsKeys.usage];
  for (const key of [...stale, keys.queueJobs]) client.setQueryData(key, [job(4)]);
  applyEvent(client, { payload: job(4, { status: "running" }), type: "job.progress" });
  vi.advanceTimersByTime(500).useRealTimers();
  const refreshed = stale.map((key) => client.getQueryState(key)?.isInvalidated);
  expect(refreshed).toEqual([true, true, false]);
});

test("queue counts go stale when a job changes state, not on its progress", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const state = queueState({ queued: 1 });
  client.setQueryData(keys.job(4), job(4));
  client.setQueryData(keys.queue, state);
  applyEvent(client, { payload: { ...job(4), status: "running" }, type: "job.progress" });
  vi.advanceTimersByTime(500);
  expect(client.getQueryState(keys.queue)?.isInvalidated).toBe(true);
  client.setQueryData(keys.queue, state);
  applyEvent(client, {
    payload: { ...job(4), progress: 50, status: "running" },
    type: "job.progress",
  });
  vi.advanceTimersByTime(500).useRealTimers();
  expect(client.getQueryState(keys.queue)?.isInvalidated).toBe(false);
});

test("events during a next-page fetch apply to the pages it returns without refetching", async () => {
  const client = new QueryClient();
  const filter: MediaFilter = {};
  const query = {
    getNextPageParam: (page: Pages<StoreMedia>["pages"][number]) => page.nextCursor || undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      pageParam ? next : Promise.resolve(pages([[media(9), media(5)]], "more").pages[0]),
    queryKey: keys.media(filter),
  };
  let answer!: (value: Pages<StoreMedia>["pages"][number]) => void;
  const next = new Promise<Pages<StoreMedia>["pages"][number]>((resolve) => (answer = resolve));
  await client.fetchInfiniteQuery(query);
  const observer = new InfiniteQueryObserver(client, query);
  const unsubscribe = observer.subscribe(() => {});
  const fetching = observer.fetchNextPage();
  const refetch = vi.spyOn(client, "invalidateQueries");
  applyEvent(client, { payload: media(7), type: "media.created" });
  answer(pages([[media(3)]]).pages[0]);
  await fetching;
  expect(ids(client, keys.media(filter))).toEqual([[9, 7, 5], [3]]);
  expect(refetch.mock.calls.filter(([f]) => f?.queryKey?.[0] === "media")).toHaveLength(0);
  unsubscribe();
});

test("gallery summaries refresh only for changes they count", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const counts = keys.pageCounts("image");
  const stale = () => {
    vi.advanceTimersByTime(500);
    const was = client.getQueryState(counts)?.isInvalidated;
    client.setQueryData(counts, {});
    return was;
  };
  client.setQueryData(counts, {});
  client.setQueryData(keys.item(5), media(5, { viewedAt: 1 }));
  applyEvent(client, { payload: media(6, { hidden: true }), type: "media.created" });
  applyEvent(client, { payload: media(5, { viewedAt: 2 }), type: "media.marked" });
  expect(stale()).toBe(false);
  applyEvent(client, { payload: media(5, { tags: ["gum"], viewedAt: 2 }), type: "media.updated" });
  expect(stale()).toBe(true);
  vi.useRealTimers();
});

test("a shown list refreshes beside its query, so changes meanwhile show at once", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const filter: MediaFilter = {};
  let answer!: (value: Pages<StoreMedia>["pages"][number]) => void;
  const query = {
    getNextPageParam: () => undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: () => new Promise<Pages<StoreMedia>["pages"][number]>((resolve) => (answer = resolve)),
    queryKey: keys.media(filter),
  };
  client.setQueryData(keys.media(filter), pages([[media(9), media(5)]]));
  const unsubscribe = new InfiniteQueryObserver(client, {
    ...query,
    staleTime: Infinity,
  }).subscribe(() => {});
  refreshSoon(client, keys.media(filter), true);
  vi.advanceTimersByTime(500);
  vi.useRealTimers();
  expect(client.getQueryState(keys.media(filter))?.fetchStatus).toBe("idle");
  applyEvent(client, { payload: media(9), type: "media.deleted" });
  expect(ids(client, keys.media(filter))).toEqual([[5]]);
  answer(pages([[media(8), media(7), media(5)]]).pages[0]);
  await new Promise((later) => setTimeout(later));
  expect(ids(client, keys.media(filter))).toEqual([[8, 7, 5]]);
  unsubscribe();
});

test("a list that pages on while it refreshes keeps the pages it gained", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const key = keys.media({ q: "gum" });
  let answer!: (value: Pages<StoreMedia>["pages"][number]) => void;
  client.setQueryData(key, pages([[media(9), media(8)]]));
  const unsubscribe = new InfiniteQueryObserver(client, {
    getNextPageParam: () => undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: () => new Promise<Pages<StoreMedia>["pages"][number]>((resolve) => (answer = resolve)),
    queryKey: key,
    staleTime: Infinity,
  }).subscribe(() => {});
  refreshSoon(client, key, true);
  vi.advanceTimersByTime(500);
  vi.useRealTimers();
  // The next page lands before the refresh of the first does.
  client.setQueryData(key, pages([[media(9), media(8)], [media(7)]]));
  answer(pages([[media(9), media(8)]]).pages[0]);
  await new Promise((later) => setTimeout(later));
  expect(ids(client, key)).toEqual([[9, 8], [7]]);
  unsubscribe();
});

test("in-flight beside refetches are not matched by queriesUnder prefix indexing", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const key = keys.media({});
  let answer!: (value: Pages<StoreMedia>["pages"][number]) => void;
  client.setQueryData(key, pages([[media(9), media(8)]]));
  const unsubscribe = new InfiniteQueryObserver(client, {
    getNextPageParam: () => undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: () => new Promise<Pages<StoreMedia>["pages"][number]>((resolve) => (answer = resolve)),
    queryKey: key,
    staleTime: Infinity,
  }).subscribe(() => {});
  refreshSoon(client, key, true);
  vi.advanceTimersByTime(500);
  vi.useRealTimers();
  const under = [...queriesUnder(client, keys.mediaLists)];
  expect(under.map((q) => q.queryKey)).toEqual([key]);
  answer(pages([[media(9), media(8)]]).pages[0]);
  await new Promise((later) => setTimeout(later));
  unsubscribe();
});

test("the models are read again for as long as Radiance isn't answering, another failure twice", () => {
  // The text models are read the same way.
  expect(assistantQueries.models().retry).toBe(queries.models().retry);
  const retry = queries.models().retry as (failures: number, error: Error) => boolean;
  const failed = (status: number) => new StudioError("GET /api/models", status, "");
  expect([424, 502, 503, 504].map((status) => retry(50, failed(status)))).not.toContain(false);
  expect([1, 2].map((failures) => retry(failures, failed(500)))).toEqual([true, false]);
  expect(retry(0, failed(403))).toBe(false);
});

test("media events scope summaries to their kind and sets to matching filters", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const imageCounts = keys.pageCounts("image");
  const videoCounts = keys.pageCounts("video");
  const chatSets = queries.allSets({ origin: "chat", "origin-ref": "c1" }).queryKey;
  const trailSets = queries.allSets({ "origin-ref-prefix": "trail:", kind: "image" }).queryKey;
  for (const key of [imageCounts, videoCounts, chatSets, trailSets]) client.setQueryData(key, []);
  applyEvent(client, {
    payload: media(11, { kind: "image", origin: "chat", originRef: "c1", setId: 5 }),
    type: "media.created",
  });
  vi.advanceTimersByTime(500).useRealTimers();
  expect(client.getQueryState(imageCounts)?.isInvalidated).toBe(true);
  expect(client.getQueryState(videoCounts)?.isInvalidated).toBe(false);
  expect(client.getQueryState(chatSets)?.isInvalidated).toBe(true);
  expect(client.getQueryState(trailSets)?.isInvalidated).toBe(false);
});

test("hidden-tab queries defer refetches until they become visible again", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  let visible = false;
  setQueryVisibility((q) => (q.queryKey[0] === "gallery-counts" ? visible : true));
  try {
    const fetchCounts = vi.fn(async () => ({ all: 1 }));
    const key = keys.pageCounts("image");
    client.setQueryData(key, { all: 0 });
    const unsubscribe = new QueryObserver(client, {
      queryFn: fetchCounts,
      queryKey: key,
      staleTime: Infinity,
    }).subscribe(() => {});
    refreshSoon(client, key);
    vi.advanceTimersByTime(500);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(fetchCounts).not.toHaveBeenCalled();
    visible = true;
    refetchVisible(client);
    await vi.runAllTimersAsync();
    expect(fetchCounts).toHaveBeenCalledTimes(1);
    unsubscribe();
  } finally {
    setQueryVisibility(() => true);
    vi.useRealTimers();
  }
});

test("a change during a hidden query's read is read once it shows, not lost as that read lands", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  let visible = true,
    all = 1;
  setQueryVisibility(() => visible);
  try {
    const key = keys.pageCounts("image");
    const answers: (() => void)[] = [];
    const fetchCounts = vi.fn(() => {
      const now = { all };
      return new Promise<typeof now>((resolve) => answers.push(() => resolve(now)));
    });
    client.setQueryData(key, { all: 0 });
    const unsubscribe = new QueryObserver(client, {
      queryFn: fetchCounts,
      queryKey: key,
      staleTime: Infinity,
    }).subscribe(() => {});
    refreshSoon(client, key);
    await vi.advanceTimersByTimeAsync(500);
    visible = false;
    all = 2;
    refreshSoon(client, key);
    await vi.advanceTimersByTimeAsync(500);
    answers[0]!();
    await vi.runAllTimersAsync();
    // Hidden, it reads nothing more yet.
    expect(fetchCounts).toHaveBeenCalledTimes(1);
    visible = true;
    refetchVisible(client);
    answers[1]!();
    await vi.runAllTimersAsync();
    expect(client.getQueryData(key)).toEqual({ all: 2 });
    unsubscribe();
  } finally {
    setQueryVisibility(() => true);
    vi.useRealTimers();
  }
});

test("a list more than two pages deep reads again only once shown anew", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const read = vi.fn(async () => pages([[media(1)]]).pages[0]!);
  const show = (filter: MediaFilter, deep: number) => {
    const queryKey = keys.media(filter);
    client.setQueryData(queryKey, pages(Array.from({ length: deep }, (_, i) => [media(9 - i)])));
    return new InfiniteQueryObserver(client, {
      getNextPageParam: () => undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: read,
      queryKey,
      staleTime: Infinity,
    }).subscribe(() => {});
  };
  const shown = [show({ q: "deep" }, 3), show({ q: "short" }, 2)];
  try {
    refreshSoon(client, keys.media({ q: "deep" }), true);
    await vi.advanceTimersByTimeAsync(600);
    expect(read).not.toHaveBeenCalled();
    expect(client.getQueryState(keys.media({ q: "deep" }))?.isInvalidated).toBe(true);
    refreshSoon(client, keys.media({ q: "short" }), true);
    await vi.advanceTimersByTimeAsync(600);
    expect(read).toHaveBeenCalledTimes(1);
    refetchVisible(client);
    await vi.advanceTimersByTimeAsync(600);
    expect(read).toHaveBeenCalledTimes(2);
    expect(client.getQueryState(keys.media({ q: "deep" }))?.isInvalidated).toBe(false);
  } finally {
    for (const hide of shown) hide();
    vi.useRealTimers();
  }
});
