import { expect, test } from "vitest";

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
  expect(redlibViewed("/r/pics+aww", views)).toBe("/r/pics+aww/top?t=week");
  expect(redlibViewed("/", views)).toBe("/hot");
  expect(redlibViewed("/r/pics/new", views)).toBe("/r/pics/new");
  expect(redlibViewed("/user/Some-User/submitted", views)).toBe(
    "/user/Some-User/submitted?sort=new",
  );
  expect(redlibViewed("/search?q=red+fox", views)).toBe("/search?q=red+fox&sort=relevance&t=all");
  expect(redlibViewed("/comments/abc", views)).toBe("/comments/abc");
  expect(redlibPlace("/r/pics/top?t=month&after=x")).toStrictEqual({
    kind: "subreddit",
    base: "/r/pics",
    view: { sort: "top", period: "month" },
    sorted: true,
  });
  expect(redlibPlace("/top")?.view).toStrictEqual({ sort: "top", period: "day" });
  expect(redlibPlace("/r/pics/search?q=cat&restrict_sr=on&sort=new")?.base).toBe(
    "/r/pics/search?q=cat&restrict_sr=on",
  );
  for (const path of ["/r/pics/comments/abc", "/r/pics/wiki", "/settings", "/search"])
    expect(redlibPlace(path)).toBeUndefined();
});

test("subreddits come from names, r/ paths and Redlib links, sorted without repeats", () => {
  expect(
    redlibSubreddits("Pics r/aww, https://redlib.example.test/r/EarthPorn+pics/ /r/aww"),
  ).toStrictEqual(["aww", "earthporn", "pics"]);
  expect(() => redlibSubreddits("pics r/a")).toThrow(/Invalid subreddit: a\./);
});

test("a user's pages name them and their bookmark opens their posts", () => {
  for (const path of ["/u/Some-User", "/user/Some-User/submitted?sort=top", "/user/Some-User#x"])
    expect(redlibUser(path)).toBe("Some-User");
  for (const path of ["/r/pics", "/user/", "/user/[deleted]", "/users/name"])
    expect(redlibUser(path)).toBeUndefined();
  const feed = redlibUserFeed("Some-User");
  expect(feed).toStrictEqual({ name: "u/Some-User", path: "/user/Some-User/submitted" });
  expect(redlibUser(feed.path)).toBe("Some-User");
  expect(isRedlibFeedPath(feed.path)).toBeTruthy();
  expect(isRedlibFeedPath("/user/Some-User")).toBeFalsy();
});

test("a single subreddit's pages name it and its bookmark opens its posts", () => {
  for (const path of ["/r/Pics", "/r/pics/top?t=week", "/r/pics/comments/abc/title"])
    expect(redlibSubreddit(path)).toBe("pics");
  for (const path of ["/r/pics+aww", "/r/", "/user/pics", "/search?q=pics"])
    expect(redlibSubreddit(path)).toBeUndefined();
  const feed = redlibSubredditFeed("pics");
  expect(feed).toStrictEqual({ name: "r/pics", path: "/r/pics" });
  expect(isRedlibFeedPath(feed.path)).toBeTruthy();
});

test("an emptied feed path has no subreddits", () => {
  expect(redlibFeedSubreddits(redlibFeedPath([]))).toStrictEqual([]);
  expect(redlibFeedSubreddits("/r/Pics+aww")).toStrictEqual(["pics", "aww"]);
});
