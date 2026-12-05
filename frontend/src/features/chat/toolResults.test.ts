import assert from "node:assert/strict";
import test from "node:test";

import { toolOutcome, toolTitle } from "./toolResults.ts";

test("a tool's media, queued jobs and errors are read from its reply", () => {
  const media = { id: 4, kind: "image" };
  const search = JSON.stringify({ items: [{ media, thumbnail: "/api/media/4/thumb" }, { media }] });
  assert.deepEqual(toolOutcome(search), { media: [media], jobs: [] });
  const queued = JSON.stringify({ jobs: [{ id: 9, status: "queued" }], note: "Queued" });
  assert.deepEqual(toolOutcome(queued), { media: [], jobs: [9] });
  assert.deepEqual(toolOutcome('{"error":"This tool is unavailable"}'), {
    error: "This tool is unavailable",
    media: [],
    jobs: [],
  });
  assert.deepEqual(toolOutcome("not json"), { media: [], jobs: [] });
  assert.equal(toolTitle("more_like_this"), "More Like This");
});
