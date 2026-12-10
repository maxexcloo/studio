import type { StoreJob } from "studio-web/types";
import { expect, test } from "vitest";

import { groupSummary, linePositions, newPositions, queueEntries, timeLeft } from "./queueModel.ts";

const job = (id: number, extra: Partial<StoreJob> = {}): StoreJob => ({
  createdAt: id,
  groupId: id,
  id,
  kind: "image",
  model: "fixture",
  origin: "composer",
  progress: 0,
  provider: "radiance",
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
  expect(entries.map((entry) => entry.id)).toStrictEqual(["6", "5", "group:3", "2", "1"]);
});

test("moving rows renumbers only the jobs whose place changes, ahead of later work", () => {
  const entries = queueEntries([job(1, { queuePosition: -2 }), job(2, { queuePosition: -1 })]);
  expect(newPositions([...entries].reverse())).toStrictEqual([
    { id: 2, position: -2 },
    { id: 1, position: -1 },
  ]);
  expect(newPositions(entries)).toStrictEqual([]);
});

test("held jobs keep no place in line", () => {
  const state = {
    done: null,
    failed: 0,
    held: false,
    heldGroups: [1],
    paused: false,
    queued: 2,
    running: 0,
  };
  expect([...linePositions([job(1), job(2)], state)]).toStrictEqual([[2, 1]]);
});

test("a run with finished jobs stays one row counting what is done", () => {
  const [entry] = queueEntries([job(7, { groupId: 3 })], { 3: 2 });
  expect(entry).toMatchObject({ id: "group:3", done: 2 });
  expect(groupSummary(entry!.jobs, false, entry!.done)).toBe("2 of 3 Done");
});

test("time left follows the pace since progress was first seen", () => {
  const running = (progress: number, updatedAt: number) =>
    job(8, { progress, status: "running", updatedAt });
  expect(timeLeft(running(10, 1000))).toBe("");
  expect(timeLeft(running(30, 5000))).toBe("About 15 s Left");
  expect(timeLeft(running(40, 61_000))).toBe("About 2 min Left");
});
