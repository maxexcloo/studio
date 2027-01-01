import { QueryClient } from "@tanstack/query-core";
import { flush } from "solid-js";
import { expect, test, vi } from "vitest";

import type { StoreJob, StoreMedia, StorePreferences, StudioEvent } from "../../api/types.gen.ts";
import type { Pages } from "../cache/lists.ts";
import { keys, type MediaFilter } from "../cache/queries.ts";
import { settingsKeys } from "../cache/settings.ts";
import { gallerySet, ids, job, media, pages, queueState } from "../items/fixtures.ts";
import { type Preview, cachedJob, settleFailed, upsertJob } from "../items/jobs.ts";
import { assistantKeys } from "../prompts/assistant.ts";
import { applyEvent } from "./events.ts";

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

test("imported items stay out of the default gallery and join Imported or Uploads", () => {
  const all: MediaFilter = {};
  const imported: MediaFilter = { imported: "1" };
  const uploads: MediaFilter = { uploads: "1" };
  const client = seed([all, imported, uploads], pages([[media(1)]]));
  send(client, {
    payload: media(2, { origin: "civitai", prompt: "a heron in ink wash" }),
    type: "media.created",
  });
  send(client, {
    payload: media(3, { origin: "import", prompt: "a painted vase" }),
    type: "media.created",
  });
  expect(ids(client, keys.media(all))).toEqual([[1]]);
  expect(ids(client, keys.media(imported))).toEqual([[3, 2, 1]]);
  expect(ids(client, keys.media(uploads))).toEqual([[3, 1]]);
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
  vi.useFakeTimers();
  const hidden: MediaFilter = { verdict: "hide" };
  const client = seed([{}, hidden], pages([[media(9), media(5)]]));
  client.setQueryData(keys.media(hidden), pages([[]]));
  client.setQueryData(keys.pageCounts("image"), {});
  // Simulate an optimistic hide that already updated the item before the event arrives.
  client.setQueryData(keys.item(5), media(5, { verdict: "hide" }));
  send(client, { payload: media(5, { verdict: "hide" }), type: "media.verdict" });
  expect(ids(client, keys.media({}))).toEqual([[9]]);
  expect(ids(client, keys.media(hidden))).toEqual([[5]]);
  vi.advanceTimersByTime(500);
  expect(client.getQueryState(keys.pageCounts("image"))?.isInvalidated).toBe(true);
  client.setQueryData(keys.pageCounts("image"), {});
  client.setQueryData(keys.item(5), media(5));
  send(client, { payload: media(5), type: "media.verdict" });
  expect(ids(client, keys.media({}))).toEqual([[9, 5]]);
  expect(ids(client, keys.media(hidden))).toEqual([[]]);
  vi.advanceTimersByTime(500).useRealTimers();
  expect(client.getQueryState(keys.pageCounts("image"))?.isInvalidated).toBe(true);
});

test("a hide keeps the item where it was chosen or any verdict lists", () => {
  const chosen: MediaFilter = { id: ["9", "5"] };
  const any: MediaFilter = { "origin-ref": "trail:a", verdict: "any" };
  const client = seed([chosen], pages([[media(9), media(5)]]));
  client.setQueryData(keys.media(any), pages([[media(5, { originRef: "trail:a" })]]));
  send(client, {
    payload: media(5, { verdict: "hide", originRef: "trail:a" }),
    type: "media.verdict",
  });
  expect(ids(client, keys.media(chosen))).toEqual([[9, 5]]);
  expect(ids(client, keys.media(any))).toEqual([[5]]);
});

test("an archived item stays where any review lists, and leaves the gallery", () => {
  const any: MediaFilter = { "origin-ref": "trail:a", verdict: "any", review: "any" };
  const step = (fields = {}) => media(5, { originRef: "trail:a", ...fields });
  const client = seed([{}], pages([[media(9), step()]]));
  client.setQueryData(keys.media(any), pages([[step()]]));
  send(client, { payload: step({ review: "archived" }), type: "media.updated" });
  expect(ids(client, keys.media({}))).toEqual([[9]]);
  expect(ids(client, keys.media(any))).toEqual([[5]]);
});

test("a titled set renames its items and refreshes the sets", () => {
  const client = seed([{}], pages([[media(9, { setId: 3 }), media(5)]]));
  client.setQueryData(keys.sets, []);
  send(client, {
    payload: gallerySet(3, { title: "Night", notes: "For the poster." }),
    type: "set.updated",
  });
  const items = client.getQueryData<Pages<StoreMedia>>(keys.media({}))?.pages[0]?.items;
  expect(items?.map((item) => [item.setTitle, item.setNotes])).toEqual([
    ["Night", "For the poster."],
    [undefined, undefined],
  ]);
  expect(client.getQueryState(keys.sets)?.isInvalidated).toBe(true);
});

test("filters only the server can evaluate are refetched, not guessed", () => {
  vi.useFakeTimers();
  const search: MediaFilter = { q: "gum tree" };
  const chosen = keys.media({ id: ["9"] });
  const client = seed([search, { kind: "video" }, { id: ["9"] }], pages([[media(9)]]));
  send(client, { payload: media(7), type: "media.created" });
  expect(client.getQueryState(keys.media(search))?.isInvalidated).toBe(false);
  vi.advanceTimersByTime(500);
  expect(client.getQueryState(keys.media(search))?.isInvalidated).toBe(true);
  expect(client.getQueryState(keys.media({ kind: "video" }))?.isInvalidated).toBe(false);
  expect(client.getQueryState(chosen)?.isInvalidated).toBe(false);
  expect(ids(client, keys.media(search))).toEqual([[9]]);
  // A Like changes nothing the server filters on, so the listed item is patched in place.
  send(client, { payload: { ...media(9), verdict: "star" }, type: "media.verdict" });
  vi.advanceTimersByTime(500);
  expect(client.getQueryState(chosen)?.isInvalidated).toBe(false);
  send(client, { payload: { ...media(9), tags: ["gum"] }, type: "media.updated" });
  vi.advanceTimersByTime(500).useRealTimers();
  expect(client.getQueryState(chosen)?.isInvalidated).toBe(true);
});

test("facet filters and unordered sorts refetch rather than insert", () => {
  const lists: MediaFilter[] = [
    { family: ["flux"] },
    { lora: ["detail"] },
    { collection: "c" },
    { comparisons: "1" },
    { similar: "9" },
    { "min-duration": "6.5", "max-duration": "11" },
    { seed: "s", sort: "shuffle" },
    { seed: "s", sort: "best" },
  ];
  const pile: MediaFilter = { "comparison-id": "42" };
  vi.useFakeTimers();
  const client = seed([...lists, pile], pages([[media(9)]]));
  send(client, { payload: media(7), type: "media.created" });
  vi.advanceTimersByTime(500).useRealTimers();
  for (const filter of lists) {
    expect(client.getQueryState(keys.media(filter))?.isInvalidated).toBe(true);
    expect(ids(client, keys.media(filter))).toEqual([[9]]);
  }
  expect(client.getQueryState(keys.media(pile))?.isInvalidated).toBe(false);
  expect(ids(client, keys.media(pile))).toEqual([[9]]);
  send(client, { payload: media(8, { comparisonId: 42 }), type: "media.created" });
  expect(ids(client, keys.media(pile))).toEqual([[9, 8]]);
});

test("a delete removes the item everywhere and refreshes sets only when it had one", () => {
  vi.useFakeTimers();
  const client = seed([{}], pages([[media(9), media(5, { setId: 3 })]]));
  client.setQueryData(keys.item(5), media(5, { setId: 3 }));
  client.setQueryData(keys.versions(9), [media(9), media(5)]);
  client.setQueryData(keys.sets, pages([[]]));
  send(client, { payload: { id: 9 }, type: "media.deleted" });
  vi.advanceTimersByTime(500);
  expect(client.getQueryState(keys.sets)?.isInvalidated).toBe(false);
  send(client, { payload: { id: 5 }, type: "media.deleted" });
  vi.advanceTimersByTime(500).useRealTimers();
  expect(ids(client, keys.media({}))).toEqual([[]]);
  expect(client.getQueryData(keys.item(5))).toBeUndefined();
  expect(client.getQueryState(keys.sets)?.isInvalidated).toBe(true);
});

test("the saved voices are read again once one, or the clip it was saved from, goes or comes back", () => {
  const client = new QueryClient();
  const voices = () => {
    client.setQueryData(keys.savedVoices, {
      starters: [],
      voices: [{ id: 1, media: 7, name: "Ada", transcript: "Hello." }],
    });
    return () => client.getQueryState(keys.savedVoices)?.isInvalidated;
  };
  let stale = voices();
  send(client, { payload: { id: 8 }, type: "media.deleted" });
  send(client, { payload: media(9), type: "media.created" });
  expect(stale()).toBe(false);
  for (const event of [
    { payload: { id: 7 }, type: "media.deleted" },
    { payload: media(7, { kind: "audio" }), type: "media.created" },
    { payload: { id: 1 }, type: "voice.deleted" },
  ] as StudioEvent[]) {
    stale = voices();
    send(client, event);
    expect(stale()).toBe(true);
  }
});

test("a new version or derived result refreshes the family it joins", () => {
  const client = new QueryClient();
  for (const id of [1, 8]) client.setQueryData(keys.versions(id), [media(id)]);
  client.setQueryData(keys.derived(8), []);
  send(client, { payload: media(2, { parentId: 1 }), type: "media.created" });
  expect(client.getQueryState(keys.versions(1))?.isInvalidated).toBe(true);
  expect(client.getQueryState(keys.versions(8))?.isInvalidated).toBe(false);
  const reference = { references: [{ id: 8, role: "reference" }] };
  send(client, { payload: media(3, { settings: reference }), type: "media.created" });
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
  expect(client.getQueryData<Preview[]>(keys.previews(4))?.map((p) => p.url)).toEqual([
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
  expect(client.getQueryData<Preview[]>(keys.previews(4))).toBeUndefined();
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

test("a read of several jobs follows each job after the job's own entry has gone", () => {
  const client = new QueryClient();
  const read = [...keys.jobBatches, 4, 7];
  client.setQueryData(read, { 4: job(4, { updatedAt: 10 }), 7: job(7, { updatedAt: 10 }) });
  send(client, { payload: job(4, { status: "running", updatedAt: 20 }), type: "job.progress" });
  client.removeQueries({ queryKey: keys.job(4) });
  send(client, { payload: job(4, { status: "done", updatedAt: 30 }), type: "job.done" });
  // A retry stands in for the job it retries; an older copy changes nothing.
  send(client, { payload: job(9, { retryOf: 7, updatedAt: 5 }), type: "job.queued" });
  upsertJob(client, job(4, { status: "queued", updatedAt: 10 }));
  client.removeQueries({ queryKey: keys.job(4) });
  upsertJob(client, job(4, { status: "queued", updatedAt: 10 }));
  const now = client.getQueryData<Record<number, StoreJob>>(read)!;
  expect([now[4]!.status, now[7]!.id]).toEqual(["done", 9]);
});

test("a cloud fallback updates the job with its message", () => {
  const client = new QueryClient();
  client.setQueryData(keys.job(4), job(4, { updatedAt: 10 }));
  const message = "Switched from Flux 2 at the cloud limit";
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
  // The refetch waits for the cache to tell its readers the fetch landed.
  await new Promise((later) => setTimeout(later));
  expect(client.getQueryState(keys.media({}))?.isInvalidated).toBe(true);
  const listRefetches = refetch.mock.calls.filter(
    ([filters]) => filters?.queryKey?.[0] === "media",
  );
  expect(listRefetches).toHaveLength(1);
});

test("marking the rest viewed empties Review's lists, and undoing it reads them again", () => {
  vi.useFakeTimers();
  const review: MediaFilter = { review: "pending", viewed: "false" };
  const client = seed([review], pages([[media(9), media(5)]]));
  client.setQueryData(keys.item(5), media(5, { review: "pending" }));
  send(client, { payload: { ids: [5] }, type: "gallery.viewed" });
  expect(ids(client, keys.media(review))).toEqual([[9]]);
  expect(client.getQueryData<StoreMedia>(keys.item(5))).toMatchObject({ review: "reviewed" });
  vi.advanceTimersByTime(500);
  client.setQueryData(keys.media(review), pages([[media(9)]]));
  send(client, { payload: { ids: [5] }, type: "gallery.unviewed" });
  vi.advanceTimersByTime(500).useRealTimers();
  expect(client.getQueryState(keys.media(review))?.isInvalidated).toBe(true);
  const item = client.getQueryData<StoreMedia>(keys.item(5));
  expect(item?.review).toBe("pending");
  expect(item?.viewedAt).toBeUndefined();
});

test("a viewed mark reaches the item's own record but leaves lists as they were", () => {
  const client = seed([{}], pages([[media(5)]]));
  send(client, { payload: media(5, { viewedAt: 1 }), type: "media.marked" });
  expect(client.getQueryData(keys.media({}))).toEqual(pages([[media(5)]]));
  expect(client.getQueryData(keys.item(5))).toEqual(media(5, { viewedAt: 1 }));
});

test("media changes refresh gallery facets once they settle", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  client.setQueryData(keys.facets({ kind: "image" }), { aspects: [] });
  client.setQueryData(keys.facets({ kind: "video" }), { aspects: [] });
  send(client, { payload: media(5, { title: "Marked" }), type: "media.marked" });
  expect(client.getQueryState(keys.facets({ kind: "image" }))?.isInvalidated).toBe(false);
  vi.advanceTimersByTime(500).useRealTimers();
  expect(client.getQueryState(keys.facets({ kind: "image" }))?.isInvalidated).toBe(true);
  // A mark counts only among the item's own kind.
  expect(client.getQueryState(keys.facets({ kind: "video" }))?.isInvalidated).toBe(false);
});

test("a saved collection refreshes its own media, timeline and counts and the collection list, not others", () => {
  const client = seed([{}, { collection: "a" }, { collection: "b" }], pages([[media(1)]]));
  client.setQueryData(keys.collections, []);
  client.setQueryData(keys.views, []);
  for (const collection of ["a", "b"]) {
    client.setQueryData(keys.facets({ collection }), {});
    client.setQueryData(keys.timeline({ collection }), {});
  }
  send(client, {
    payload: { count: 1, kinds: { image: 1 }, id: "a", name: "A" },
    type: "gallery.collection.saved",
  });
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  expect(stale(keys.collections)).toBe(true);
  expect(stale(keys.views)).toBe(true);
  expect(stale(keys.media({ collection: "a" }))).toBe(true);
  expect(stale(keys.media({ collection: "b" }))).toBe(false);
  expect(stale(keys.media({}))).toBe(false);
  expect(stale(keys.facets({ collection: "a" }))).toBe(true);
  expect(stale(keys.facets({ collection: "b" }))).toBe(false);
  expect(stale(keys.timeline({ collection: "a" }))).toBe(true);
  expect(stale(keys.timeline({ collection: "b" }))).toBe(false);
});

test("queue state replaces the cached state", () => {
  const client = new QueryClient();
  const state = queueState({ failed: 1, paused: true, queued: 2 });
  send(client, { payload: state, type: "queue.state" });
  expect(client.getQueryData(keys.queue)).toEqual(state);
});

test("the queue lists unfinished and failed jobs and refetches when counts disagree", () => {
  const client = new QueryClient();
  const listed = () => client.getQueryData<StoreJob[]>(keys.queueJobs)?.map((each) => each.id);
  client.setQueryData(keys.queueJobs, [job(4)]);
  send(client, { payload: job(5), type: "job.queued" });
  const waiting = client.getQueryData<StoreJob[]>(keys.queueJobs)?.[0];
  // Progress updates the job where it is and leaves the others' copies alone.
  send(client, { payload: job(4, { progress: 50, status: "running" }), type: "job.progress" });
  expect(listed()).toEqual([5, 4]);
  expect(client.getQueryData<StoreJob[]>(keys.queueJobs)?.[0]).toBe(waiting);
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

test("a job's steps move its progress without touching the queue's list, and end with it", () => {
  const client = new QueryClient();
  const running = job(41, { phase: "sample", progress: 10, status: "running" });
  client.setQueryData(keys.queueJobs, [running]);
  const list = client.getQueryData(keys.queueJobs);
  const progress = () => (flush(), cachedJob(client, 41)?.progress);
  const shown = cachedJob(client, 41)!;
  send(client, { payload: { id: 41, phase: "decode", progress: 75 }, type: "job.step" });
  expect(progress()).toBe(75);
  // A job already read follows its steps too.
  expect([shown.phase, shown.progress]).toEqual(["decode", 75]);
  // A save that only got further is as quiet.
  send(client, { payload: { ...running, progress: 80, updatedAt: 90 }, type: "job.progress" });
  expect(progress()).toBe(80);
  expect(client.getQueryData(keys.queueJobs)).toBe(list);
  send(client, {
    payload: { ...running, progress: 100, status: "cancelled", updatedAt: 91 },
    type: "job.cancelled",
  });
  expect(client.getQueryData(keys.queueJobs)).toEqual([]);
  // A step that trails the end says nothing.
  send(client, { payload: { id: 41, progress: 85 }, type: "job.step" });
  expect(progress()).toBe(100);
});

test("cleared failed jobs leave the queue in place, and a partial clear reads it again", () => {
  const client = new QueryClient();
  const seedQueue = () =>
    client.setQueryData(keys.queueJobs, [
      job(3),
      job(2, { status: "failed" }),
      job(1, { status: "failed" }),
    ]);
  const listed = () => client.getQueryData<StoreJob[]>(keys.queueJobs)?.map((each) => each.id);
  const stale = () => client.getQueryState(keys.queueJobs)?.isInvalidated;
  seedQueue();
  settleFailed(client, 2);
  expect([listed(), stale()]).toEqual([[3, 2, 1], false]);
  settleFailed(client, 0);
  expect([listed(), stale()]).toEqual([[3], false]);
  seedQueue();
  settleFailed(client, 1);
  expect([listed(), stale()]).toEqual([[3, 2, 1], true]);
});

test("changed preferences replace the cached ones", () => {
  const client = new QueryClient();
  client.setQueryData(keys.preferences, { promptHistory: true });
  send(client, { payload: { tileCaptions: "always" }, type: "preferences.changed" });
  expect(client.getQueryData(keys.preferences)).toEqual({ tileCaptions: "always" });
});

test("a patch changes only the settings it carries, and one that names a model reads the models again", () => {
  const client = new QueryClient();
  const patch = (payload: StorePreferences) =>
    send(client, { payload, type: "preferences.patched" });
  // Alone, a patch isn't the preferences.
  patch({ seenImages: 1 });
  expect(client.getQueryData(keys.preferences)).toBeUndefined();
  const before = { appearance: { accent: "teal" }, chatDraft: "Half", textModel: "one" } as const;
  client.setQueryData(keys.preferences, before);
  client.setQueryData(assistantKeys.models, { data: [] });
  client.setQueryData(keys.models, []);
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  patch({ appearance: { accent: "teal", preset: "bloom" }, seenImages: 2 });
  expect(client.getQueryData(keys.preferences)).toEqual({
    ...before,
    appearance: { accent: "teal", preset: "bloom" },
    seenImages: 2,
  });
  expect([stale(assistantKeys.models), stale(keys.models)]).toEqual([false, false]);
  patch({ textModel: "two" });
  expect([stale(assistantKeys.models), stale(keys.models)]).toEqual([true, false]);
  patch({ videoModel: "clip" });
  expect(stale(keys.models)).toBe(true);
});

test("a patch that arrives while the preferences load is kept", async () => {
  const client = new QueryClient();
  const load = Promise.withResolvers<StorePreferences>();
  const read = client.fetchQuery({ queryFn: () => load.promise, queryKey: keys.preferences });
  send(client, { payload: { seenImages: 2 }, type: "preferences.patched" });
  load.resolve({ promptHistory: true, seenImages: 1 });
  await read;
  await vi.waitFor(() =>
    expect(client.getQueryData(keys.preferences)).toEqual({ promptHistory: true, seenImages: 2 }),
  );
});

test("changed presets read the text models again, and other preferences leave them", () => {
  const client = new QueryClient();
  client.setQueryData(keys.preferences, {});
  client.setQueryData(assistantKeys.models, { data: [] });
  const stale = () => client.getQueryState(assistantKeys.models)?.isInvalidated;
  send(client, { payload: { tileCaptions: "always" }, type: "preferences.changed" });
  expect(stale()).toBe(false);
  const chatPresets = [{ model: "one", name: "Helper" }];
  send(client, { payload: { chatPresets }, type: "preferences.changed" });
  expect(stale()).toBe(true);
});

test("media.embedded refreshes description counts and similarity searches, not plain lists", () => {
  vi.useFakeTimers();
  const client = seed([{}, { similar: "5" }, { q: "harbour" }], pages([[media(5)]]));
  client.setQueryData(settingsKeys.descriptions, { missingVectors: 1 });
  send(client, { payload: { ids: [5] }, type: "media.embedded" });
  vi.advanceTimersByTime(500).useRealTimers();
  expect(client.getQueryState(settingsKeys.descriptions)?.isInvalidated).toBe(true);
  expect(client.getQueryState(keys.media({ similar: "5" }))?.isInvalidated).toBe(true);
  expect(client.getQueryState(keys.media({ q: "harbour" }))?.isInvalidated).toBe(false);
  expect(client.getQueryState(keys.media({}))?.isInvalidated).toBe(false);
});

test("only the server adds to Discards, and a kept one leaves them", () => {
  const discards: MediaFilter = { discards: "1" };
  const client = seed([discards], pages([[media(5, { hidden: true })]]));
  send(client, { payload: media(9), type: "media.created" });
  expect(ids(client, keys.media(discards))).toEqual([[5]]);
  send(client, { payload: media(5), type: "media.verdict" });
  expect(ids(client, keys.media(discards))).toEqual([[]]);
});
