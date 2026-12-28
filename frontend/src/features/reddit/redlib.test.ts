import { expect, test } from "vitest";

import {
  exportFeeds,
  importFeeds,
  listingAddress,
  listingPath,
  memberOf,
  placeKind,
  placeLabel,
  readAddress,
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

test("Browse's address names the place, its sort or search and the post open, and reads back", () => {
  const listing: Listing = {
    place: "/r/pics",
    sort: "top",
    period: "week",
    q: "",
    everywhere: false,
    searchSort: "relevance",
    searchPeriod: "all",
  };
  expect(listingAddress(listing)).toBe("/r/pics/top?t=week");
  expect(listingAddress({ ...listing, place: "", sort: "hot" }, "abc123")).toBe(
    "/hot/comments/abc123",
  );
  expect(listingAddress({ ...listing, q: "grey heron" })).toBe(
    "/r/pics/search?q=grey+heron&sort=relevance&t=all",
  );
  expect(listingAddress({ ...listing, q: "heron", everywhere: true })).toBe(
    "/search?q=heron&sort=relevance&t=all",
  );
  expect(readAddress("/r/pics/top?t=week")).toMatchObject({
    place: "/r/pics",
    sort: "top",
    period: "week",
  });
  // A subreddit named for a sort is still a place.
  expect(readAddress("/r/top")).toMatchObject({ place: "/r/top", sort: undefined });
  expect(readAddress("/user/heronwatcher/submitted/new/comments/ABC123")).toMatchObject({
    place: "/user/heronwatcher/submitted",
    sort: "new",
    post: "abc123",
  });
  expect(readAddress("/r/pics/search?q=grey+heron&sort=top&t=month")).toMatchObject({
    place: "/r/pics",
    q: "grey heron",
    everywhere: false,
    searchSort: "top",
    period: "month",
  });
  expect(readAddress("/search?q=heron")).toMatchObject({ place: "", q: "heron", everywhere: true });
  expect(readAddress("/saved")).toMatchObject({ place: "/saved" });
  // Older links have no leading slash, and name a user as Reddit's short links do.
  expect(readAddress("r/a+b")).toMatchObject({ place: "/r/a+b" });
  expect(readAddress("u/heronwatcher")).toMatchObject({ place: "/user/heronwatcher/submitted" });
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
  expect(redditLink("https://www.reddit.com/search/?q=grey+heron&sort=top&t=month")).toEqual({
    place: "",
    q: "grey heron",
    everywhere: true,
    searchSort: "top",
    period: "month",
  });
  expect(redditLink("https://www.reddit.com/r/pics/search?q=heron&sort=comments")).toEqual({
    place: "/r/pics",
    q: "heron",
    everywhere: false,
    searchSort: "comments",
    period: undefined,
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

test("Importing the feeds as exported changes nothing", () => {
  const feeds = [
    { id: "art", name: "Art", subreddits: ["pics"] },
    { id: "art-birds", name: "Art: Birds", subreddits: ["birding", "Herons"] },
    { id: "art-2", name: "Art", subreddits: ["museum"] },
    { id: "robin", name: "Robin: Posts", subreddits: [], user: "Robin" },
  ];
  expect(importFeeds(exportFeeds(feeds), feeds)).toEqual({ feeds, read: 4 });
  expect(importFeeds(exportFeeds(feeds.slice(1, 2)), []).feeds[0]!.name).toBe("Art: Birds");
  expect(importFeeds("Mix: https://www.reddit.com/r/pics+art", []).feeds[0]!.name).toBe("Mix");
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
