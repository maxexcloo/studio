import { expect, test } from "vitest";

import { toolOutcome, toolTitle } from "./toolResults.ts";

test("a tool's media, queued jobs and errors are read from its reply", () => {
  const media = { id: 4, kind: "image" };
  const search = JSON.stringify({ items: [{ media, thumbnail: "/api/media/4/thumb" }, { media }] });
  expect(toolOutcome(search)).toEqual({ media: [media], jobs: [] });
  const queued = JSON.stringify({ jobs: [{ id: 9, status: "queued" }], note: "Queued" });
  expect(toolOutcome(queued)).toEqual({ media: [], jobs: [9] });
  expect(toolOutcome('{"error":"This tool is unavailable"}')).toEqual({
    error: "This tool is unavailable",
    media: [],
    jobs: [],
  });
  expect(toolOutcome("not json")).toEqual({ media: [], jobs: [] });
  expect(toolTitle("more_like_this")).toBe("More Like This");
});
