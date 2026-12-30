import { expect, test, vi } from "vitest";

import type { StoreJob } from "../../../api/types.gen";

vi.mock("../conversation/queries", () => ({ chatResults: () => ({}) }));
vi.mock("../../../queries/client/client", () => ({ ready: () => undefined }));
vi.mock("../../../queries/jobs/job-batch", () => ({ same: Object.is, useJobs: () => ({}) }));
vi.mock("../../../app/viewer/viewer-link", () => ({}));
const { shownItems } = await import("./listing");

const job = (status: string, ...ids: number[]) =>
  ({ status, results: ids.map((id) => ({ id })) }) as StoreJob;

test("a chat's viewer pages through all it made, a copied chat's results and what was sent, once each", () => {
  expect(
    shownItems(
      [30, 10],
      [job("done", 10, 20), job("running", 99), undefined],
      [{ media: [{ id: 25 }], jobs: [1] }],
      [{ images: [5, 30] }, {}],
    ),
  ).toEqual([5, 10, 20, 25, 30]);
});

test("what a search found stays its own", () => {
  expect(shownItems([1], [], [{ media: [{ id: 7 }], jobs: [] }], [])).toEqual([1]);
});
