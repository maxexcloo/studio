import { expect, test } from "vitest";

import type { StoreJob } from "../../api/types.gen";
import { runs } from "./model.ts";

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
