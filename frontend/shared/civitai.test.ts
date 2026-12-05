import { expect, test } from "vitest";

import {
  civitaiBookmarkTarget,
  civitaiPage,
  civitaiPath,
  civitaiSearch,
  civitaiSiteUrl,
  isCivitaiBookmark,
  isCivitaiDomain,
  isCivitaiHost,
} from "./civitai.ts";

test("pages round-trip through their paths and refuse what Civitai's browser doesn't show", () => {
  for (const path of [
    "/models",
    "/models/42",
    "/models/42?rating=1&rating=2",
    "/images?baseModels=Flux.1+D&sort=Newest&username=alice",
    "/models?query=fox&types=LORA&types=LoCon&period=AllTime",
    "/models?tag=base+model",
    "/videos?username=bob",
    "/videos?tag=seaside&tagId=48&prompt=blue+water&rating=2&rating=4",
  ])
    expect(civitaiPath(civitaiPage(path)!)).toBe(path);
  for (const path of [
    "//civitai.com/models",
    "/models/42?x=1",
    "/models/42?rating=32",
    "/models?types=Wildcards",
    "/images?query=fox",
    "/videos?tag=anime",
    "/images?modelVersionId=abc",
    "/images?rating=32",
    "/videos?tagId=sea",
    "/models?username=a%20b",
    "/users",
  ])
    expect(civitaiPage(path), path).toBeUndefined();
});

test("a creator or a narrowed search can be bookmarked; the plain listing can't", () => {
  expect(civitaiBookmarkTarget(civitaiSearch("models"))).toBeUndefined();
  expect(
    civitaiBookmarkTarget(civitaiSearch("images", { username: "alice", sort: "Newest" })),
  ).toStrictEqual({
    name: "alice's Images",
    path: "/images?sort=Newest&period=AllTime&username=alice",
    creator: true,
  });
  const search = civitaiBookmarkTarget(
    civitaiSearch("models", { query: "fox", types: ["LORA"], period: "AllTime" }),
  )!;
  expect(search).toStrictEqual({
    name: 'Models · "fox" · LoRAs · All Time',
    path: "/models?query=fox&types=LORA&period=AllTime",
    creator: false,
  });
  expect(isCivitaiBookmark({ id: "1", ...search, creator: undefined }) === false).toBeTruthy();
  expect(isCivitaiBookmark({ id: "1", name: search.name, path: search.path })).toBeTruthy();
  expect(
    isCivitaiBookmark({ id: "1", name: "x", path: "/models?types=LORA&query=fox" }),
  ).toBeFalsy();
});

test("Civitai's two sites and their media hosts are Civitai's, and mature pages open on .red", () => {
  for (const host of ["civitai.com", "civitai.red"]) expect(isCivitaiHost(host)).toBeTruthy();
  expect(isCivitaiHost("image.civitai.red")).toBeFalsy();
  for (const host of ["image.civitai.com", "image.civitai.red", "civitai.red"])
    expect(isCivitaiDomain(host)).toBeTruthy();
  for (const host of ["civitai.com.example", "evilcivitai.red"])
    expect(isCivitaiDomain(host)).toBeFalsy();
  expect(civitaiSiteUrl("/images/9")).toBe("https://civitai.com/images/9");
  expect(civitaiSiteUrl("/images/9", true)).toBe("https://civitai.red/images/9");
});
