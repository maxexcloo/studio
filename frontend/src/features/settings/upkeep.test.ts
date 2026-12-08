import { expect, test } from "vitest";

import { upkeepSummary } from "./upkeep";

const status = { captions: 0, captionsOn: true, failed: 0, vectors: 0, vectorsOn: true };

test("Gallery Upkeep reads as one line of what is left", () => {
  expect(upkeepSummary({ ...status, captions: 1992, vectors: 14918 })).toBe("14,918 to describe");
  expect(upkeepSummary({ ...status, captions: 9, nextRun: "2026-12-09T01:00:00+11:00" })).toMatch(
    /^9 to describe · next run \d\d:\d\d$/,
  );
  expect(upkeepSummary({ ...status, failed: 3 })).toBe(
    "Every item is described · 3 items couldn't be described",
  );
  // A pass with no model waits forever, so it never counts.
  expect(upkeepSummary({ ...status, captions: 40, vectorsOn: false })).toBe("40 to describe");
  expect(upkeepSummary({ ...status, captions: 40, captionsOn: false })).toBe(
    "Every item is described",
  );
});
