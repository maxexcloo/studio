import assert from "node:assert/strict";
import test from "node:test";

import {
  isRedlibFeedPath,
  redlibDefaultViews,
  redlibFeedPath,
  redlibFeedSubreddits,
  redlibPlace,
  redlibSubreddit,
  redlibSubredditFeed,
  redlibSubreddits,
  redlibUser,
  redlibUserFeed,
  redlibViewed,
} from "./redlib.ts";

test("a listing opens in its kind's view unless its path chose one", () => {
  const views = { ...redlibDefaultViews, subreddit: { sort: "top", period: "week" } };
  assert.equal(redlibViewed("/r/pics+aww", views), "/r/pics+aww/top?t=week");
  assert.equal(redlibViewed("/", views), "/hot");
  assert.equal(redlibViewed("/r/pics/new", views), "/r/pics/new");
  assert.equal(
    redlibViewed("/user/Some-User/submitted", views),
    "/user/Some-User/submitted?sort=new",
  );
  assert.equal(redlibViewed("/search?q=red+fox", views), "/search?q=red+fox&sort=relevance&t=all");
  assert.equal(redlibViewed("/comments/abc", views), "/comments/abc");
  assert.deepEqual(redlibPlace("/r/pics/top?t=month&after=x"), {
    kind: "subreddit",
    base: "/r/pics",
    view: { sort: "top", period: "month" },
    sorted: true,
  });
  assert.deepEqual(redlibPlace("/top")?.view, { sort: "top", period: "day" });
  assert.equal(
    redlibPlace("/r/pics/search?q=cat&restrict_sr=on&sort=new")?.base,
    "/r/pics/search?q=cat&restrict_sr=on",
  );
  for (const path of ["/r/pics/comments/abc", "/r/pics/wiki", "/settings", "/search"])
    assert.equal(redlibPlace(path), undefined);
});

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

test("a single subreddit's pages name it and its bookmark opens its posts", () => {
  for (const path of ["/r/Pics", "/r/pics/top?t=week", "/r/pics/comments/abc/title"])
    assert.equal(redlibSubreddit(path), "pics");
  for (const path of ["/r/pics+aww", "/r/", "/user/pics", "/search?q=pics"])
    assert.equal(redlibSubreddit(path), undefined);
  const feed = redlibSubredditFeed("pics");
  assert.deepEqual(feed, { name: "r/pics", path: "/r/pics" });
  assert.ok(isRedlibFeedPath(feed.path));
});

test("an emptied feed path has no subreddits", () => {
  assert.deepEqual(redlibFeedSubreddits(redlibFeedPath([])), []);
  assert.deepEqual(redlibFeedSubreddits("/r/Pics+aww"), ["pics", "aww"]);
});
