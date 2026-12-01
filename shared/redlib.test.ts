import assert from "node:assert/strict";
import test from "node:test";

import { redlibFeedPath, redlibFeedSubreddits, redlibSubreddits } from "./redlib.ts";

test("subreddits come from names, r/ paths and Redlib links, sorted without repeats", () => {
  assert.deepEqual(
    redlibSubreddits("Pics r/aww, https://redlib.example.test/r/EarthPorn+pics/ /r/aww"),
    ["aww", "earthporn", "pics"],
  );
  assert.throws(() => redlibSubreddits("pics r/a"), /Invalid subreddit: a\./);
});

test("an emptied feed path has no subreddits", () => {
  assert.deepEqual(redlibFeedSubreddits(redlibFeedPath([])), []);
  assert.deepEqual(redlibFeedSubreddits("/r/Pics+aww"), ["pics", "aww"]);
});
