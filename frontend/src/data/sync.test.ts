import { expect, test } from "vitest";

import type { StudioEvent } from "../api/types.gen.ts";
import { job } from "./fixtures.ts";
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
