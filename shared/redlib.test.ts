import assert from "node:assert/strict";
import test from "node:test";

import { redlibSubreddits } from "./redlib.ts";

test("subreddits come from names, r/ paths and Redlib links, sorted without repeats", () => {
  assert.deepEqual(
    redlibSubreddits("Pics r/aww, https://redlib.example.test/r/EarthPorn+pics/ /r/aww"),
    ["aww", "earthporn", "pics"],
  );
  assert.throws(() => redlibSubreddits("pics r/a"), /Invalid subreddit: a\./);
});
