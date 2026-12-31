import { expect, test } from "vitest";

import type { StoreJob } from "../../../api/types.gen";
import { followUpsOf } from "./follow-ups";

const job = (id: number, parentId?: number, ...made: number[]) =>
  ({ id, parentId, results: made.map((item) => ({ id: item })), status: "done" }) as StoreJob;
const asIs = (j: StoreJob) => j;

test("a job started from an item joins it, and so does one started from what that job made", () => {
  expect(followUpsOf([1], [job(12, 5), job(11, 1, 5)], asIs)).toEqual([11, 12]);
});

test("a job started in another chat, or from no item, stays out", () => {
  expect(followUpsOf([1], [job(11, 2, 1), job(12)], asIs)).toEqual([]);
});

test("a job counts what it has made by now, not when it started", () => {
  const started = { ...job(11, 1), status: "queued" } as StoreJob;
  const now = (j: StoreJob) => (j.id === 11 ? job(11, 1, 5) : j);
  expect(followUpsOf([1], [started, job(12, 5)], now)).toEqual([11, 12]);
});
