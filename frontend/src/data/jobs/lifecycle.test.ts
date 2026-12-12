import { expect, test } from "vitest";

import { job } from "../fixtures.ts";
import { feedEntry } from "./lifecycle.ts";

const previews = [{ index: 0, step: 2, url: "/api/jobs/4/previews/0?step=2" }];

test("a job moves from queued through progress to its final media", () => {
  expect(feedEntry(job(4), previews)).toMatchObject({ phase: "queued", previews: [] });
  expect(feedEntry(job(4, { progress: 40, status: "running" }), previews)).toMatchObject({
    phase: "running",
    previews,
    progress: 40,
  });
  expect(
    feedEntry(
      job(4, {
        progress: 90,
        results: [7, 8].map((id) => ({ id, kind: "image", width: 1, height: 1 })),
        status: "done",
      }),
      previews,
    ),
  ).toMatchObject({
    mediaIds: [7, 8],
    phase: "done",
    previews: [],
    progress: 100,
  });
});

test("failed and cancelled jobs explain themselves and show no media", () => {
  expect(
    feedEntry(job(4, { error: "Radiance is unavailable", status: "failed" }), previews),
  ).toMatchObject({
    error: "Radiance is unavailable",
    mediaIds: [],
    phase: "failed",
  });
  expect(feedEntry(job(4, { status: "cancelling" }), previews)).toMatchObject({
    phase: "cancelling",
    previews,
  });
  expect(feedEntry(job(4, { status: "cancelled" }), previews)).toMatchObject({
    phase: "cancelled",
    previews: [],
  });
});
