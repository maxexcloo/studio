import assert from "node:assert/strict";
import test from "node:test";

import {
  civitaiBookmarkTarget,
  civitaiPage,
  civitaiPath,
  civitaiSearch,
  isCivitaiBookmark,
} from "./civitai.ts";

test("pages round-trip through their paths and refuse what Civitai's browser doesn't show", () => {
  for (const path of [
    "/models",
    "/models/42",
    "/images?baseModels=Flux.1+D&sort=Newest&username=alice",
    "/models?query=fox&types=LORA&types=LoCon&period=AllTime",
    "/models?tag=base+model",
    "/videos?username=bob",
  ])
    assert.equal(civitaiPath(civitaiPage(path)!), path);
  for (const path of [
    "//civitai.com/models",
    "/models/42?x=1",
    "/models?types=Wildcards",
    "/images?query=fox",
    "/videos?tag=anime",
    "/images?modelVersionId=abc",
    "/models?username=a%20b",
    "/users",
  ])
    assert.equal(civitaiPage(path), undefined, path);
});

test("a creator or a narrowed search can be bookmarked; the plain listing can't", () => {
  assert.equal(civitaiBookmarkTarget(civitaiSearch("models")), undefined);
  assert.deepEqual(
    civitaiBookmarkTarget(civitaiSearch("images", { username: "alice", sort: "Newest" })),
    {
      name: "alice's Images",
      path: "/images?sort=Newest&period=AllTime&username=alice",
      creator: true,
    },
  );
  const search = civitaiBookmarkTarget(
    civitaiSearch("models", { query: "fox", types: ["LORA"], period: "AllTime" }),
  )!;
  assert.deepEqual(search, {
    name: 'Models · "fox" · LoRAs · All Time',
    path: "/models?query=fox&types=LORA&period=AllTime",
    creator: false,
  });
  assert.ok(isCivitaiBookmark({ id: "1", ...search, creator: undefined }) === false);
  assert.ok(isCivitaiBookmark({ id: "1", name: search.name, path: search.path }));
  assert.ok(!isCivitaiBookmark({ id: "1", name: "x", path: "/models?types=LORA&query=fox" }));
});
