import assert from "node:assert/strict";
import test from "node:test";

import {
  isRedlibFeedPath,
  redlibFeedPath,
  redlibFeedSubreddits,
  redlibSubreddits,
  redlibUser,
  redlibUserFeed,
} from "./redlib.ts";

test("subreddits come from names, r/ paths and Redlib links, sorted without repeats", () => {
  assert.deepEqual(
    redlibSubreddits("Pics r/aww, https://redlib.example.test/r/EarthPorn+pics/ /r/aww"),
    ["aww", "earthporn", "pics"],
  );
  assert.throws(() => redlibSubreddits("pics r/a"), /Invalid subreddit: a\./);
});

test("a user's pages name them and their bookmark opens their posts", () => {
  for (const path of ["/u/Some-User", "/user/Some-User/submitted?sort=top", "/user/Some-User#x"])
    assert.equal(redlibUser(path), "Some-User");
  for (const path of ["/r/pics", "/user/", "/user/[deleted]", "/users/name"])
    assert.equal(redlibUser(path), undefined);
  const feed = redlibUserFeed("Some-User");
  assert.deepEqual(feed, { name: "u/Some-User", path: "/user/Some-User/submitted" });
  assert.equal(redlibUser(feed.path), "Some-User");
  assert.ok(isRedlibFeedPath(feed.path));
  assert.ok(!isRedlibFeedPath("/user/Some-User"));
});

test("an emptied feed path has no subreddits", () => {
  assert.deepEqual(redlibFeedSubreddits(redlibFeedPath([])), []);
  assert.deepEqual(redlibFeedSubreddits("/r/Pics+aww"), ["pics", "aww"]);
});
