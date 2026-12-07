import { expect, test } from "vitest";

import { civitaiPage, civitaiPath, civitaiSiteUrl } from "./civitai.ts";
import { civitaiThumb, civitaiVideo } from "./items.ts";

test("pages round-trip through their paths and refuse what Civitai's browser doesn't show", () => {
  for (const path of [
    "/models",
    "/models/42",
    "/models/42?rating=1&rating=2",
    "/images?baseModels=Flux.1+D&sort=Newest&username=alice",
    "/models?query=fox&types=lora&types=locon&period=AllTime",
    "/models?tag=base+model",
    "/videos?username=bob",
    "/videos?prompt=blue+water&rating=2&rating=4",
    "/images?tag=moss&tagId=77",
  ])
    expect(civitaiPath(civitaiPage(path)!)).toBe(path);
  for (const path of [
    "//civitai.com/models",
    "/models/42?x=1",
    "/models/42?rating=32",
    "/models?types=Wildcards",
    "/images?query=fox",
    "/videos?tag=anime",
    "/videos?tagId=moss",
    "/images?modelVersionId=abc",
    "/images?rating=32",
    "/models?username=a%20b",
    "/users",
  ])
    expect(civitaiPage(path), path).toBeUndefined();
});

test("mature pages open on civitai.red", () => {
  expect(civitaiSiteUrl("/images/9")).toBe("https://civitai.com/images/9");
  expect(civitaiSiteUrl("/images/9", true)).toBe("https://civitai.red/images/9");
});

test("tiles ask for small optimised stills and the viewer for a transcoded video", () => {
  const video = "https://image.civitai.com/key/uuid/original=true/uuid.mp4";
  expect(civitaiThumb(video)).toBe(
    "https://image.civitai.com/key/uuid/anim=false,width=450,optimized=true/uuid.mp4",
  );
  expect(civitaiVideo(video, 720)).toBe(
    "https://image.civitai.com/key/uuid/transcode=true,width=720/uuid.mp4",
  );
  expect(civitaiThumb("https://image.civitai.com/key/uuid/uuid.jpeg")).toBe(
    "https://image.civitai.com/key/uuid/anim=false,width=450,optimized=true/uuid.jpeg",
  );
  expect(civitaiThumb("https://example.com/a.png")).toBe("https://example.com/a.png");
});
