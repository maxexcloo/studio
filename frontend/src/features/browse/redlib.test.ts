import { expect, test } from "vitest";

import {
  exportFeeds,
  importFeeds,
  listingPath,
  memberOf,
  placeKind,
  placeLabel,
  redditLink,
  typed,
  type Listing,
} from "./redlib";

const at = (patch: Partial<Listing>): string =>
  listingPath({
    place: "",
    sort: "hot",
    period: "week",
    q: "",
    everywhere: false,
    searchSort: "relevance",
    searchPeriod: "all",
    ...patch,
  });

test("Listings name their sort, and a time range only where it ranks one", () => {
  expect(at({})).toBe("/hot");
  expect(at({ place: "/r/pics", sort: "top" })).toBe("/r/pics/top?t=week");
  expect(at({ place: "/r/pics", sort: "rising" })).toBe("/r/pics/rising");
  expect(at({ place: "/user/robin/submitted", sort: "controversial" })).toBe(
    "/user/robin/submitted?sort=controversial&t=week",
  );
});

test("Searches stay within their place unless sent everywhere", () => {
  expect(at({ place: "/r/pics+birds", q: "red fox" })).toBe(
    "/r/pics+birds/search?q=red+fox&restrict_sr=on&sort=relevance&t=all",
  );
  expect(at({ place: "/r/pics", q: "fox", everywhere: true })).toBe(
    "/search?q=fox&sort=relevance&t=all",
  );
  expect(at({ place: "/r/popular", q: "fox" })).toBe("/search?q=fox&sort=relevance&t=all");
  expect(at({ place: "/user/robin/submitted", q: "fox" })).toBe(
    "/search?q=author%3Arobin+fox&sort=relevance&t=all",
  );
});

test("Links, names and multireddits open what they name", () => {
  expect(redditLink("r/birds+pics")).toMatchObject({ place: "/r/birds+pics" });
  expect(redditLink("u/robin")).toMatchObject({ place: "/user/robin/submitted" });
  expect(redditLink("https://old.reddit.com/r/pics/controversial/?t=year")).toEqual({
    place: "/r/pics",
    sort: "controversial",
    period: "year",
  });
  expect(redditLink("https://redd.it/abc1")).toMatchObject({ post: { id: "abc1" } });
  expect(
    redditLink("https://redlib.example/r/pics/comments/abc1/x/", "https://redlib.example"),
  ).toEqual({ post: { id: "abc1", subreddit: "pics" } });
  expect(redditLink("https://www.reddit.com/gallery/abc1")).toEqual({
    post: { id: "abc1", subreddit: undefined },
  });
  expect(redditLink("https://www.reddit.com/r/pics/s/Ab12")).toEqual({
    share: { subreddit: "pics", code: "Ab12" },
  });
  expect(redditLink("https://www.reddit.com/u/robin/s/Ab12")).toEqual({
    share: { subreddit: "u_robin", code: "Ab12" },
  });
  expect(redditLink("https://redlib.example/r/pics")).toBeUndefined();
  expect(redditLink("heron at dawn")).toBeUndefined();
});

test("Reddit's own places are not subreddits to save", () => {
  expect(memberOf("/r/popular")).toBeUndefined();
  expect(memberOf("/r/Birds")).toEqual({ kind: "subreddit", name: "birds" });
  expect(placeLabel("/r/a1+b2", [{ id: "x", name: "Mix", subreddits: ["a1", "b2"] }])).toBe("Mix");
});

test("Feeds export as lines that import again, adding to a feed of the same name", () => {
  const feeds = [
    { id: "birds", name: "Birds", subreddits: ["birding", "herons"] },
    { id: "robin", name: "Robin", subreddits: [], user: "robin" },
  ];
  expect(exportFeeds(feeds)).toBe("Birds: birding+herons\nRobin: u/robin");
  expect(importFeeds(exportFeeds(feeds), []).feeds).toEqual(feeds);
  const merged = importFeeds("birds: r/owls\nhttps://www.reddit.com/r/pics+art/\n\n:", feeds);
  expect(merged.read).toBe(2);
  expect(merged.feeds[0]!.subreddits).toEqual(["birding", "herons", "owls"]);
  expect(merged.feeds[2]).toEqual({
    id: "pics-art",
    name: "pics & art",
    subreddits: ["pics", "art"],
  });
});

test("Each kind of place keeps a sort of its own", () => {
  expect(placeKind("")).toBe("front");
  expect(placeKind("/r/all")).toBe("front");
  expect(placeKind("/r/pics+birds")).toBe("subreddit");
  expect(placeKind("/user/robin/submitted")).toBe("user");
});

test("Typed subreddits name the entry that isn't one", () => {
  expect(typed("pics, r/Birds https://www.reddit.com/r/art/")).toEqual({
    names: ["pics", "birds", "art"],
    invalid: undefined,
  });
  expect(typed("pics bad!name").invalid).toBe("bad!name");
});
