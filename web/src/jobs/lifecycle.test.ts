import { expect, test } from "vitest";

import { job } from "../fixtures.ts";
import { feedEntry } from "./lifecycle.ts";

const preview = { index: 0, step: 2, url: "/api/jobs/4/previews/0?step=2" };

test("a job moves from placeholder through progress to its final media", () => {
  expect(feedEntry(job(-1, { status: "submitting" }), undefined).phase).toBe("placeholder");
  expect(feedEntry(job(4), preview)).toMatchObject({ phase: "queued", preview: undefined });
  expect(feedEntry(job(4, { progress: 40, status: "running" }), preview)).toMatchObject({
    phase: "running",
    preview,
    progress: 40,
  });
  expect(
    feedEntry(job(4, { progress: 90, resultIds: [7, 8], status: "done" }), preview),
  ).toMatchObject({
    mediaIds: [7, 8],
    phase: "done",
    preview: undefined,
    progress: 100,
  });
});

test("failed and cancelled jobs explain themselves and show no media", () => {
  expect(
    feedEntry(job(4, { error: "Radiance is unavailable", status: "failed" }), preview),
  ).toMatchObject({
    error: "Radiance is unavailable",
    mediaIds: [],
    phase: "failed",
  });
  expect(feedEntry(job(4, { status: "cancelling" }), preview)).toMatchObject({
    phase: "cancelling",
    preview,
  });
  expect(feedEntry(job(4, { status: "cancelled" }), preview)).toMatchObject({
    phase: "cancelled",
    preview: undefined,
  });
});
