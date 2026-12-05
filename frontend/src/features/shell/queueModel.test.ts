import assert from "node:assert/strict";
import test from "node:test";

import type { StoreJob } from "studio-web/types";

import { linePositions, newPositions, queueEntries } from "./queueModel.ts";

const job = (id: number, extra: Partial<StoreJob> = {}): StoreJob => ({
  createdAt: id,
  groupId: id,
  id,
  kind: "image",
  model: "fixture",
  progress: 0,
  queuePosition: 0,
  resultIds: null,
  retryable: true,
  status: "queued",
  updatedAt: id,
  ...extra,
});

test("rows run in dispatch order with groups together and Dream after the account's work", () => {
  const entries = queueEntries([
    job(1, { status: "failed" }),
    job(2, { origin: "dream" }),
    job(3, { groupId: 3 }),
    job(4, { groupId: 3 }),
    job(5, { queuePosition: -1 }),
    job(6, { status: "running" }),
  ]);
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ["6", "5", "group:3", "2", "1"],
  );
});

test("moving rows renumbers only the jobs whose place changes, ahead of later work", () => {
  const entries = queueEntries([job(1, { queuePosition: -2 }), job(2, { queuePosition: -1 })]);
  assert.deepEqual(newPositions([...entries].reverse()), [
    { id: 2, position: -2 },
    { id: 1, position: -1 },
  ]);
  assert.deepEqual(newPositions(entries), []);
});

test("held jobs keep no place in line", () => {
  const state = { failed: 0, held: false, heldGroups: [1], paused: false, queued: 2, running: 0 };
  assert.deepEqual([...linePositions([job(1), job(2)], state)], [[2, 1]]);
});
