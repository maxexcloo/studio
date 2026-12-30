import { expect, test } from "vitest";

import type { StoreJob } from "../../../api/types.gen";
import { byRun, cardWork, jobGroups } from "./runs";

const job = (id: number, status: string, groupId = 1) => ({ id, status, groupId }) as StoreJob;

test("a card's failed jobs count only while Activity lists them", () => {
  const jobs = [job(1, "queued"), job(2, "running"), job(3, "failed"), job(4, "failed"), undefined];
  const work = cardWork(jobs, [{ id: 1 }, { id: 2 }, { id: 3 }]);
  expect(work.waiting.map((j) => j.id)).toEqual([1]);
  expect(work.running.map((j) => j.id)).toEqual([2]);
  expect(work.failed.map((j) => j.id)).toEqual([3]);
});

test("a run all on one card is stopped whole, a lone job's too", () => {
  const own = [job(1, "running"), job(2, "queued")];
  expect(byRun(own, own, ["queued", "running"])).toEqual({ runs: [1], jobs: [] });
  expect(byRun([own[0]!], [own[0]!], ["queued", "running"])).toEqual({ runs: [1], jobs: [] });
});

test("a run a reply's other cards share is stopped job by job, what waits first", () => {
  const own = [job(1, "running"), job(2, "queued"), job(9, "queued", 9)];
  const queue = [...own, job(3, "running")];
  const by = byRun(own, queue, ["queued", "running"]);
  expect(by.runs).toEqual([9]);
  expect(by.jobs.map((j) => j.id)).toEqual([2, 1]);
  // Nothing else of the run waits, so stopping what waits can't reach another card.
  expect(byRun([own[1]!], queue, ["queued"]).runs).toEqual([1]);
});

test("a call's jobs group by subject and model, in the order they first come", () => {
  const of = (model: string, setId?: number) => ({ model, setId });
  expect(jobGroups([of("a"), of("b"), of("a"), of("b")])).toEqual([
    [0, 2],
    [1, 3],
  ]);
  expect(jobGroups([of("a", 1), of("a", 2), of("b", 1), of("a", 1)])).toEqual([[0, 3], [1], [2]]);
  expect(jobGroups([of("a"), of("a")])).toEqual([[0, 1]]);
});
