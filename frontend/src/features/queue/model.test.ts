import { expect, test } from "vitest";

import type { StoreJob } from "../../api/types.gen";
import {
  entries,
  linePositions,
  runJobTitle,
  runs,
  runState,
  runTitle,
  timeLeft,
} from "./model.ts";

const job = (id: number, groupId: number, status: string, more: Partial<StoreJob> = {}) =>
  ({
    id,
    groupId,
    status,
    queuePosition: id,
    updatedAt: id,
    origin: "composer",
    ...more,
  }) as StoreJob;

test("runs list in queue order, keep failures while they have work, and end with failed runs", () => {
  const ids = (jobs: StoreJob[]) => runs(jobs).map((run) => run.map((j) => j.id));
  expect(
    ids([
      job(1, 10, "failed"),
      job(2, 20, "queued"),
      job(3, 30, "failed", { updatedAt: 9 }),
      job(4, 10, "queued"),
      job(5, 40, "queued", { origin: "dream", queuePosition: 0 }),
      job(6, 50, "running"),
      job(7, 20, "failed"),
      job(8, 50, "queued"),
    ]),
  ).toEqual([[6, 8], [2, 7], [4, 1], [5], [3]]);
});

test("a run says what it is and its jobs what tells them apart, never the prompt", () => {
  const [dream, compare, upscale] = entries([
    job(1, 1, "running", { kind: "video", origin: "dream", model: "h3" }),
    job(2, 1, "queued", { kind: "video", origin: "dream", model: "h3" }),
    job(3, 2, "queued", { origin: "composer", model: "a" }),
    job(4, 2, "queued", { origin: "composer", model: "b" }),
    job(5, 3, "queued", {
      origin: "chat",
      originDetail: "Harbours",
      model: "a",
      action: "upscale",
    }),
    job(6, 3, "queued", {
      origin: "chat",
      originDetail: "Harbours",
      model: "a",
      action: "upscale",
    }),
  ]);
  expect([runTitle(dream!), runTitle(compare!), runTitle(upscale!)]).toEqual([
    "Dream · 2 Clips",
    "Comparison",
    "Chat · Harbours · Upscale ×2",
  ]);
  expect(runJobTitle(dream!, dream!.jobs[1]!, "H3")).toBe("Clip 2");
  expect(runJobTitle(compare!, compare!.jobs[1]!, "Model B")).toBe("Model B");
});

test("a running job shows one state", () => {
  expect(runState(0, 50, undefined, true)).toBe("Loading Model");
  expect(runState(0, 50)).toBe("Starting…");
  expect(runState(86, 50, "About 10 s Left")).toBe("Step 43 of 50 · About 10 s Left");
});

test("time left waits out the model's load and a first step, then reads one way", () => {
  const at = (progress: number, s: number) =>
    timeLeft(job(201, 200, "running", { progress }), s * 1000);
  expect(at(0, 0)).toBeUndefined();
  expect(at(5, 300)).toBeUndefined();
  expect(at(10, 305)).toBeUndefined();
  expect(at(15, 310)).toBe("About 1 min Left");
  expect(at(91, 386)).toBe("About 10 s Left");
  // 56 s rounds up to a minute rather than reading "About 60 s Left".
  expect(timeLeft(job(202, 200, "running", { progress: 5 }), 0)).toBeUndefined();
  expect(timeLeft(job(202, 200, "running", { progress: 50 }), 50_000)).toBe("About 1 min Left");
});

test("a retried failure leaves its run's count, and a finished job stays in it", () => {
  entries([job(101, 100, "failed", { model: "a" }), job(102, 100, "running", { model: "a" })]);
  const [run] = entries([job(103, 100, "queued", { model: "a" })]);
  expect([run!.done, run!.total]).toEqual([1, 2]);
});

test("jobs sent one after another are numbered in the order they run", () => {
  const sent = [
    job(9, 90, "queued", { queuePosition: 0 }),
    job(8, 80, "queued", { queuePosition: 0 }),
  ];
  expect([...linePositions(sent)]).toEqual([
    [8, 1],
    [9, 2],
  ]);
});
