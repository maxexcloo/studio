import { QueryClient } from "@tanstack/query-core";
import { expect, test, vi } from "vitest";

import type { StoreJob, StoreMedia, StudioEvent } from "../api/types.gen.ts";
import { gallerySet, ids, job, media, pages, queueState } from "../fixtures.ts";
import { applyEvent } from "./events.ts";
import { type Previews, upsertJob } from "./jobs.ts";
import type { Pages } from "./lists.ts";
import { keys, type MediaFilter } from "./queries.ts";

const send = (client: QueryClient, event: StudioEvent) => applyEvent(client, event);

function seed(filters: MediaFilter[], data: Pages<StoreMedia>) {
  const client = new QueryClient();
  for (const filter of filters) client.setQueryData(keys.media(filter), data);
  return client;
}

test("a new item joins the lists it matches, in order", () => {
  const all: MediaFilter = {};
  const starred: MediaFilter = { verdict: "star" };
  const client = seed([all, starred], pages([[media(9), media(5)]]));
  send(client, { payload: media(7), type: "media.created" });
  expect(ids(client, keys.media(all))).toEqual([[9, 7, 5]]);
  expect(ids(client, keys.media(starred))).toEqual([[9, 5]]);
});

test("an item older than everything loaded waits for its own page", () => {
  const client = seed([{}], pages([[media(9), media(5)]], "cursor"));
  send(client, { payload: media(2), type: "media.created" });
  expect(ids(client, keys.media({}))).toEqual([[9, 5]]);
});

test("oldest-first lists take new items at the end once fully loaded", () => {
  const client = seed([{ sort: "oldest" }], pages([[media(1), media(5)]]));
  send(client, { payload: media(7), type: "media.created" });
  expect(ids(client, keys.media({ sort: "oldest" }))).toEqual([[1, 5, 7]]);
});

test("a verdict moves an item between filtered lists and updates its own query", () => {
  const starred: MediaFilter = { verdict: "star" };
  const client = seed([{}, starred], pages([[media(9), media(5)]]));
  client.setQueryData(keys.media(starred), pages([[media(9, { verdict: "star" })]]));
  client.setQueryData(keys.item(5), media(5));
  send(client, { payload: media(5, { verdict: "star" }), type: "media.verdict" });
  send(client, { payload: media(9), type: "media.verdict" });
  expect(ids(client, keys.media(starred))).toEqual([[5]]);
  expect(client.getQueryData<StoreMedia>(keys.item(5))?.verdict).toBe("star");
  expect(ids(client, keys.media({}))).toEqual([[9, 5]]);
});

test("a hide leaves the gallery for the Hidden filter, and Undo brings it back", () => {
  const hidden: MediaFilter = { verdict: "hide" };
  const client = seed([{}, hidden], pages([[media(9), media(5)]]));
  client.setQueryData(keys.media(hidden), pages([[]]));
  send(client, { payload: media(5, { verdict: "hide" }), type: "media.verdict" });
  expect(ids(client, keys.media({}))).toEqual([[9]]);
  expect(ids(client, keys.media(hidden))).toEqual([[5]]);
  send(client, { payload: media(5), type: "media.verdict" });
  expect(ids(client, keys.media({}))).toEqual([[9, 5]]);
});

test("a titled set renames its items and refreshes the sets", () => {
  const client = seed([{}], pages([[media(9, { setId: "s" }), media(5)]]));
  client.setQueryData(keys.sets, []);
  send(client, {
    payload: gallerySet("s", { title: "Night" }),
    type: "set.updated",
  });
  const items = client.getQueryData<Pages<StoreMedia>>(keys.media({}))?.pages[0]?.items;
  expect(items?.map((item) => item.setTitle)).toEqual(["Night", undefined]);
  expect(client.getQueryState(keys.sets)?.isInvalidated).toBe(true);
});

test("trash and restore move an item between the gallery and Trash", () => {
  const trash: MediaFilter = { trash: "true" };
  const client = seed([{}], pages([[media(9), media(5)]]));
  client.setQueryData(keys.media(trash), pages([[]]));
  send(client, { payload: media(5, { deletedAt: 1 }), type: "media.deleted" });
  expect(ids(client, keys.media({}))).toEqual([[9]]);
  expect(ids(client, keys.media(trash))).toEqual([[5]]);
  send(client, { payload: media(5), type: "media.restored" });
  expect(ids(client, keys.media({}))).toEqual([[9, 5]]);
  expect(ids(client, keys.media(trash))).toEqual([[]]);
});

test("filters only the server can evaluate are refetched, not guessed", () => {
  const search: MediaFilter = { q: "gum tree" };
  const chosen = keys.media({ id: ["9"] });
  const client = seed([search, { kind: "video" }, { id: ["9"] }], pages([[media(9)]]));
  send(client, { payload: media(7), type: "media.created" });
  expect(client.getQueryState(keys.media(search))?.isInvalidated).toBe(true);
  expect(client.getQueryState(keys.media({ kind: "video" }))?.isInvalidated).toBe(false);
  expect(client.getQueryState(chosen)?.isInvalidated).toBe(false);
  expect(ids(client, keys.media(search))).toEqual([[9]]);
  send(client, { payload: { ...media(9), verdict: "star" }, type: "media.verdict" });
  expect(client.getQueryState(chosen)?.isInvalidated).toBe(true);
});

test("facet filters and unordered sorts refetch rather than insert", () => {
  const lists: MediaFilter[] = [
    { lora: ["detail"] },
    { collection: "c" },
    { seed: "s", sort: "random" },
  ];
  const client = seed(lists, pages([[media(9)]]));
  send(client, { payload: media(7), type: "media.created" });
  for (const filter of lists) {
    expect(client.getQueryState(keys.media(filter))?.isInvalidated).toBe(true);
    expect(ids(client, keys.media(filter))).toEqual([[9]]);
  }
});

test("a purge removes the item everywhere and refreshes sets only when it had one", () => {
  const client = seed([{}], pages([[media(9), media(5, { setId: "s" })]]));
  client.setQueryData(keys.item(5), media(5, { setId: "s" }));
  client.setQueryData(keys.versions(9), [media(9), media(5)]);
  client.setQueryData(keys.sets, pages([[]]));
  send(client, { payload: { id: 9 }, type: "media.purged" });
  expect(client.getQueryState(keys.sets)?.isInvalidated).toBe(false);
  send(client, { payload: { id: 5 }, type: "media.purged" });
  expect(ids(client, keys.media({}))).toEqual([[]]);
  expect(client.getQueryData(keys.item(5))).toBeUndefined();
  expect(client.getQueryState(keys.sets)?.isInvalidated).toBe(true);
});

test("a new version or derived result refreshes the family it joins", () => {
  const client = new QueryClient();
  client.setQueryData(keys.versions(1), [media(1)]);
  client.setQueryData(keys.versions(8), [media(8)]);
  client.setQueryData(keys.derived(8), []);
  send(client, { payload: media(2, { parentId: 1 }), type: "media.created" });
  expect(client.getQueryState(keys.versions(1))?.isInvalidated).toBe(true);
  expect(client.getQueryState(keys.versions(8))?.isInvalidated).toBe(false);
  send(client, { payload: media(3, { params: { referenceIds: [8] } }), type: "media.created" });
  expect(client.getQueryState(keys.derived(8))?.isInvalidated).toBe(true);
});

test("job events update the job, attach partial previews and drop them when finished", () => {
  const client = new QueryClient();
  send(client, { payload: job(4), type: "job.queued" });
  send(client, {
    payload: job(4, { progress: 25, status: "running", updatedAt: 10 }),
    type: "job.progress",
  });
  const partial = (index: number, step: number) =>
    send(client, {
      payload: { index, step, url: `/api/jobs/4/previews/${index}` },
      type: "job.partial",
    });
  partial(1, 1);
  partial(0, 1);
  partial(0, 2);
  send(client, { payload: {}, type: "reset" });
  expect(client.getQueryData<StoreJob>(keys.job(4))?.progress).toBe(25);
  expect(client.getQueryData<Previews>(keys.previews)?.[4]?.map((p) => p.url)).toEqual([
    "/api/jobs/4/previews/0?step=2",
    "/api/jobs/4/previews/1?step=1",
  ]);
  send(client, {
    payload: job(4, {
      results: [{ id: 7, kind: "image", width: 1, height: 1 }],
      status: "done",
      updatedAt: 20,
    }),
    type: "job.done",
  });
  expect(client.getQueryData<Previews>(keys.previews)?.[4]).toBeUndefined();
  send(client, { payload: job(4, { status: "running", updatedAt: 10 }), type: "job.progress" });
  expect(client.getQueryData<StoreJob>(keys.job(4))?.status).toBe("done");
});

test("a job's older copy arriving after its events leaves the queue as they left it", () => {
  const client = new QueryClient();
  client.setQueryData(keys.queueJobs, []);
  send(client, { payload: job(4, { status: "done", updatedAt: 20 }), type: "job.done" });
  upsertJob(client, job(4, { status: "queued", updatedAt: 10 }));
  expect(client.getQueryData<StoreJob[]>(keys.queueJobs)).toEqual([]);
});

test("a cloud fallback updates the job with its message", () => {
  const client = new QueryClient();
  client.setQueryData(keys.job(4), job(4, { updatedAt: 10 }));
  const message = "Cloud limit reached, ran locally on qwen-image";
  send(client, {
    payload: job(4, { fallback: message, model: "qwen-image", updatedAt: 20 }),
    type: "job.fallback",
  });
  expect(client.getQueryData<StoreJob>(keys.job(4))?.fallback).toBe(message);
});

test("views patch in place, while a new view and a replay gap refetch", () => {
  const client = new QueryClient();
  client.setQueryData(keys.views, [{ count: 1, filters: null, id: "a", name: "A" }]);
  client.setQueryData(keys.me, { id: 1 });
  send(client, {
    payload: { count: 1, filters: null, id: "a", name: "Renamed" },
    type: "gallery.view.saved",
  });
  expect(client.getQueryData(keys.views)).toEqual([
    { count: 1, filters: null, id: "a", name: "Renamed" },
  ]);
  expect(client.getQueryState(keys.views)?.isInvalidated).toBe(false);
  send(client, {
    payload: { count: 0, filters: null, id: "b", name: "B" },
    type: "gallery.view.saved",
  });
  expect(client.getQueryState(keys.views)?.isInvalidated).toBe(true);
  expect(client.getQueryState(keys.me)?.isInvalidated).toBe(false);
  send(client, { payload: {}, type: "reset" });
  expect(client.getQueryState(keys.me)?.isInvalidated).toBe(true);
});

test("events during a fetch refetch once after that fetch settles", async () => {
  const client = new QueryClient();
  let answer!: (value: Pages<StoreMedia>) => void;
  const fetching = client.fetchQuery({
    queryFn: () => new Promise<Pages<StoreMedia>>((resolve) => (answer = resolve)),
    queryKey: keys.media({}),
  });
  const refetch = vi.spyOn(client, "invalidateQueries");
  send(client, { payload: media(7), type: "media.created" });
  send(client, { payload: media(8), type: "media.created" });
  answer(pages([[media(5)]]));
  await fetching;
  await Promise.resolve();
  expect(client.getQueryState(keys.media({}))?.isInvalidated).toBe(true);
  const listRefetches = refetch.mock.calls.filter(
    ([filters]) => filters?.queryKey?.[0] === "media",
  );
  expect(listRefetches).toHaveLength(1);
});

test("media changes refresh gallery facets once they settle", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  client.setQueryData(keys.facets({}), { aspects: [] });
  send(client, { payload: media(5, { title: "Marked" }), type: "media.marked" });
  expect(client.getQueryState(keys.facets({}))?.isInvalidated).toBe(false);
  vi.advanceTimersByTime(500).useRealTimers();
  expect(client.getQueryState(keys.facets({}))?.isInvalidated).toBe(true);
});

test("a saved collection refreshes its own media and the collection list, not other lists", () => {
  const client = seed([{}, { collection: "a" }, { collection: "b" }], pages([[media(1)]]));
  client.setQueryData(keys.collections, []);
  send(client, {
    payload: { count: 1, id: "a", name: "A" },
    type: "gallery.collection.saved",
  });
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  expect(stale(keys.collections)).toBe(true);
  expect(stale(keys.media({ collection: "a" }))).toBe(true);
  expect(stale(keys.media({ collection: "b" }))).toBe(false);
  expect(stale(keys.media({}))).toBe(false);
});

test("a failed job marks the failed list stale and queue state replaces the cached state", () => {
  const client = new QueryClient();
  client.setQueryData(keys.failedJobs, pages([[]]));
  send(client, { payload: { ...job(4), status: "failed" }, type: "job.failed" });
  expect(client.getQueryState(keys.failedJobs)?.isInvalidated).toBe(true);
  const state = queueState({ failed: 1, paused: true, queued: 2 });
  send(client, { payload: state, type: "queue.state" });
  expect(client.getQueryData(keys.queue)).toEqual(state);
});

test("queue counts go stale when a job changes state, not on its progress", () => {
  const client = new QueryClient();
  const state = queueState({ queued: 1 });
  client.setQueryData(keys.job(4), job(4));
  client.setQueryData(keys.queue, state);
  send(client, { payload: { ...job(4), status: "running" }, type: "job.progress" });
  expect(client.getQueryState(keys.queue)?.isInvalidated).toBe(true);
  client.setQueryData(keys.queue, state);
  send(client, { payload: { ...job(4), progress: 50, status: "running" }, type: "job.progress" });
  expect(client.getQueryState(keys.queue)?.isInvalidated).toBe(false);
});

test("the queue lists unfinished and failed jobs and refetches when counts disagree", () => {
  const client = new QueryClient();
  const listed = () => client.getQueryData<StoreJob[]>(keys.queueJobs)?.map((each) => each.id);
  client.setQueryData(keys.queueJobs, [job(4)]);
  send(client, { payload: job(5), type: "job.queued" });
  send(client, { payload: { ...job(4), status: "done" }, type: "job.done" });
  expect(listed()).toEqual([5]);
  send(client, { payload: { ...job(5), status: "failed" }, type: "job.failed" });
  expect(listed()).toEqual([5]);
  const state = queueState({ failed: 1 });
  send(client, { payload: state, type: "queue.state" });
  expect(client.getQueryState(keys.queueJobs)?.isInvalidated).toBe(false);
  // A retry archived the failed job; only the counts say so.
  send(client, { payload: { ...state, failed: 0, queued: 1 }, type: "queue.state" });
  expect(client.getQueryState(keys.queueJobs)?.isInvalidated).toBe(true);
});

test("changed preferences replace the cached ones", () => {
  const client = new QueryClient();
  client.setQueryData(keys.preferences, { promptHistory: true });
  send(client, { payload: { tileCaptions: true }, type: "preferences.changed" });
  expect(client.getQueryData(keys.preferences)).toEqual({ tileCaptions: true });
});
