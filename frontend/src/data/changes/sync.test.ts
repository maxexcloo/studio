import { expect, test } from "vitest";

import type { StudioEvent } from "../../api/types.gen.ts";
import { job } from "../items/fixtures.ts";
import { coalesceEvents } from "./sync.ts";

test("coalesces chat deltas, thinking and job steps per frame and flushes before structural events", () => {
  const batches: StudioEvent[][] = [];
  let flush: (() => void) | undefined;
  const queue = coalesceEvents(
    (events) => batches.push(events),
    (fn) => {
      flush = fn;
      return () => {
        if (flush === fn) flush = undefined;
      };
    },
  );

  queue.push({
    type: "chat.thinking",
    payload: { conversationId: "c1", text: "Plan ", turn: "t1" },
  });
  queue.push({
    type: "chat.thinking",
    payload: { conversationId: "c1", text: "now.", turn: "t1" },
  });
  queue.push({ type: "chat.delta", payload: { conversationId: "c1", text: "Hel", turn: "t1" } });
  queue.push({ type: "chat.delta", payload: { conversationId: "c1", text: "lo", turn: "t1" } });
  queue.push({ type: "job.step", payload: { id: 7, phase: "sample", progress: 10 } });
  queue.push({ type: "job.step", payload: { id: 7, phase: "sample", progress: 45 } });
  expect(batches).toEqual([]);

  flush!();
  expect(batches).toEqual([
    [
      { type: "chat.thinking", payload: { conversationId: "c1", text: "Plan now.", turn: "t1" } },
      { type: "chat.delta", payload: { conversationId: "c1", text: "Hello", turn: "t1" } },
      { type: "job.step", payload: { id: 7, phase: "sample", progress: 45 } },
    ],
  ]);

  // A structural event flushes earlier buffered events first in the same batch.
  queue.push({ type: "job.step", payload: { id: 7, phase: "decode", progress: 90 } });
  queue.push({ type: "job.done", payload: job(7, { status: "done" }) });
  expect(batches).toHaveLength(2);
  expect(batches[1]?.map((e) => e.type)).toEqual(["job.step", "job.done"]);
  expect(flush).toBeUndefined();
});

test("keeps only the latest partial, description count and moving download of a frame", () => {
  const batches: StudioEvent[][] = [];
  let flush: (() => void) | undefined;
  const queue = coalesceEvents(
    (events) => batches.push(events),
    (fn) => {
      flush = fn;
      return () => (flush = undefined);
    },
  );
  const partial = (url: string, step: number): StudioEvent => ({
    type: "job.partial",
    payload: { index: 0, step, url },
  });
  const download = (id: number, downloaded: number, state = "downloading") =>
    ({ type: "library.download", payload: { downloaded, id, state } }) as unknown as StudioEvent;
  const described = (done: number) =>
    ({ type: "descriptions.progress", payload: { done } }) as unknown as StudioEvent;
  for (const event of [
    partial("/a", 1),
    partial("/b", 1),
    partial("/a", 2),
    download(1, 10),
    described(1),
    download(2, 5),
    download(1, 20),
    described(2),
  ])
    queue.push(event);
  expect(batches).toEqual([]);
  flush!();
  expect(batches).toHaveLength(1);
  expect(batches[0]).toHaveLength(5);
  expect(batches[0]).toEqual(
    expect.arrayContaining([
      partial("/a", 2),
      partial("/b", 1),
      download(1, 20),
      download(2, 5),
      described(2),
    ]),
  );
  // A download that has ended is told at once.
  queue.push(download(1, 30));
  queue.push(download(1, 30, "done"));
  expect(batches[1]).toEqual([download(1, 30), download(1, 30, "done")]);
});
