import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";
import sharp from "sharp";

import type { MediaItem } from "../../frontend/src/types.ts";
import type { RouteAccount, RouteRun } from "../domain/direct-route.ts";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-reddit-"));
process.env.STUDIO_DATA_DIR = temporary;
process.env.STUDIO_REDLIB_URL = "https://redlib.example.test";
process.env.STUDIO_REDLIB_EMBED_URL = "https://embedded-redlib.example.test";
test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
const { importRedditPost, inspectRedditPost, redditPostPath } = await import("./reddit.ts");
const { registerGalleryReadRoutes } = await import("./routes.ts");
const { registerLinkImportRoute } = await import("./links.ts");
const { findDirectRoute } = await import("../domain/direct-route.ts");
const { Store } = await import("../domain/store.ts");
const { mediaFile, mediaParams } = await import("../persistence/media-paths.ts");
const { withPngText } = await import("./png-text.ts");
const { openDatabase } = await import("../persistence/runtime.ts");

type LinkOptions = Parameters<typeof registerLinkImportRoute>[1];
type Answer = {
  items: MediaItem[];
  nextCursor: string;
  collections: { id: string; count: number; title: string; url: string }[];
};

function setupRoutes(fetchReddit: typeof fetch, describeImage?: LinkOptions["describeImage"]) {
  const app = express();
  registerGalleryReadRoutes(app, {
    near: async () => null,
    similar: () => null,
    store: new Store(openDatabase(":memory:")),
    resultLink: () => "",
  });
  registerLinkImportRoute(app, {
    importLink: async () => {
      throw new Error("Expected a Reddit link.");
    },
    fetchReddit,
    describeImage,
  });
  return async (
    method: string,
    path: string,
    user: string | RouteAccount,
    options: Partial<Parameters<RouteRun>[1]> = {},
  ) => {
    const result = await findDirectRoute(app, method, path)!.run(
      typeof user === "string" ? { userId: user, role: "user" } : user,
      { params: {}, query: {}, ...options },
    );
    assert.ok("payload" in result);
    return result as { status: number; payload: Answer };
  };
}

test("subreddit checks read each state from Redlib and never guess from a failure", async () => {
  const calls: [string, RequestRedirect | undefined][] = [];
  let response: () => Response;
  const call = setupRoutes(async (url, options) => {
    calls.push([(url as URL).href, options?.redirect]);
    return response();
  });
  const check = (subreddit: string) =>
    call("POST", "/api/gallery/import/reddit/status", "viewer", { body: { subreddit } });
  const page =
    (html: string, status = 200) =>
    () =>
      new Response(html, { status });
  const cases = [
    [page('<p id="sub_name">r/AskReddit</p>'), "available"],
    [page('<div id="error"><h1>r/askreddit has been banned from Reddit</h1></div>', 404), "banned"],
    [page('<div id="error"><h1>r/askreddit is a private community</h1></div>', 403), "private"],
    [page('<div id="wall"><h1>r/askreddit is quarantined</h1></div>'), "restricted"],
    [page('<div id="error"><h1>Reddit rate limit exceeded</h1></div>'), "unknown"],
    [page('<p id="sub_name">r/askreddit</p>', 429), "unknown"],
    [() => Response.redirect("https://elsewhere.example.test/"), "unknown"],
    [
      () => {
        throw new Error("offline");
      },
      "unknown",
    ],
  ] as const;
  for (const [reply, status] of cases) {
    response = reply;
    assert.deepEqual(await check("askreddit"), { status: 200, payload: { status } });
  }
  assert.deepEqual(calls[0], ["https://redlib.example.test/r/askreddit?limit=1", "manual"]);
  assert.equal((await check("../admin")).status, 400);
  assert.equal(calls.length, cases.length);
});

const picture = (background: string) =>
  sharp({ create: { width: 24, height: 16, channels: 3, background } })
    .jpeg()
    .toBuffer();
const page = (title: string, media: string) => `<html><body>
  <h1 class="post_title">
    <a href="/r/pics/search?q=flair" class="post_flair"><span>OC</span></a>
    ${title}
  </h1>
  <!-- POST MEDIA -->
  ${media}
  <!-- POST BODY -->
  <div class="post_body"><a href="/img/in-a-comment.jpg">not the post's</a></div>
</body></html>`;

/** A stand-in for redlib.example.test: its pages and images by path, and every URL asked for. */
function fakeRedlib(routes: Record<string, string | Uint8Array | Response | (() => Response)>) {
  const asked: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = input as URL;
    asked.push(String(url));
    const found = routes[url.pathname + url.search];
    if (!found) return new Response("Not found", { status: 404 });
    if (typeof found === "function") return found();
    return typeof found === "string"
      ? new Response(found, { headers: { "content-type": "text/html" } })
      : found instanceof Response
        ? found
        : new Response(new Uint8Array(found), { headers: { "content-type": "image/jpeg" } });
  };
  return { fetch, asked };
}

test("a post or gallery link of any Reddit host reads from Redlib", () => {
  for (const [link, route] of [
    ["https://www.reddit.com/r/pics/comments/abc123/a_title/", "/comments/abc123"],
    ["https://old.reddit.com/r/pics/comments/abc123/", "/comments/abc123"],
    ["https://www.reddit.com/user/example-posts/comments/abc123/", "/comments/abc123"],
    ["https://redd.it/abc123", "/comments/abc123"],
    ["https://www.reddit.com/gallery/abc123", "/comments/abc123"],
    ["https://redlib.example.test/comments/abc123", "/comments/abc123"],
    ["https://embedded-redlib.example.test/comments/abc123", "/comments/abc123"],
    ["https://www.reddit.com/r/pics/s/Share42", "/r/pics/s/Share42"],
  ])
    assert.equal(redditPostPath(link), route, link);
  assert.throws(() => redditPostPath("https://www.reddit.com/r/pics/"), /link to a Reddit post/);
});

test("a single-image post becomes one upload recording its link and title", async () => {
  const redlib = fakeRedlib({
    "/comments/one": page(
      "Glacier at dawn &amp; dusk [OC]",
      `<div class="post_media_content"><a href="/img/one.jpeg" class="post_media_image"><img src="/img/one.jpeg"/></a></div>`,
    ),
    "/img/one.jpeg": await picture("#335577"),
  });
  const result = await importRedditPost("https://www.reddit.com/r/pics/comments/one/x/", "acct", {
    fetch: redlib.fetch,
  });
  assert.equal(result.title, "Glacier at dawn & dusk [OC]");
  assert.deepEqual(result.failed, []);
  assert.equal(result.items.length, 1);
  const [item] = result.items;
  assert.equal(item.uploaded, true);
  assert.equal(item.ownerId, "acct");
  assert.equal(item.type, "image");
  assert.deepEqual(item.source, {
    url: "https://www.reddit.com/comments/one",
    title: "Glacier at dawn & dusk [OC]",
  });
  assert.ok(redlib.asked.every((url) => url.startsWith("https://redlib.example.test/")));
});

test("a gallery retains source order, captions and partial import within the owner's Sets", async () => {
  const redlib = fakeRedlib({
    "/comments/many": page(
      "Three views",
      `<div class="gallery">
        <figure><a href="/img/a.jpeg"><img src="/img/a.jpeg"/></a><figcaption><p>Near &amp; far</p></figcaption></figure>
        <figure><a href="/img/c.gif"><img/></a></figure>
        <figure><a href="/preview/pre/b.jpeg?width=2048&amp;s=sig"><img/></a></figure>
      </div>`,
    ),
    "/img/a.jpeg": await picture("#aa3322"),
    "/preview/pre/b.jpeg?width=2048&s=sig": await picture("#22aa33"),
    "/img/c.gif": () => new Response("GIF89a", { headers: { "content-type": "image/gif" } }),
  });
  const result = await importRedditPost("https://redd.it/many", "album-owner", {
    fetch: redlib.fetch,
  });
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.failed, [{ image: 2, error: "It isn't a PNG, JPEG or WebP image." }]);
  assert.ok(!redlib.asked.some((url) => url.includes("in-a-comment")), "only the post's media");
  const [first, last] = result.items;
  assert.deepEqual(
    result.items.map(({ resultSet }) => resultSet!.index),
    [0, 2],
  );
  assert.equal(first.resultSet!.id, last.resultSet!.id);
  assert.equal(first.resultSet!.caption, "Near & far");
  assert.equal(first.source!.title, "Three views");
  const call = setupRoutes(redlib.fetch);
  const repeated = await call("POST", "/api/gallery/import/link", "album-owner", {
    body: { url: "https://embedded-redlib.example.test/gallery/many" },
  });
  assert.equal(repeated.status, 201);
  assert.deepEqual(repeated.payload, {
    ok: true,
    title: "Three views",
    imported: 2,
    failed: result.failed,
    setId: first.resultSet!.id,
  });
  const counts = await call("GET", "/api/gallery/collections", "album-owner", {
    query: { type: "image" },
  });
  assert.deepEqual(counts.payload, { chats: 0, sets: 1 });
  const collections = await call("GET", "/api/gallery/collections", "album-owner", {
    query: { type: "image", group: "sets" },
  });
  const [set] = collections.payload.collections;
  assert.equal(set.count, 2);
  assert.equal(set.id, first.resultSet!.id);
  assert.equal(set.title, "Three Views");
  assert.equal(set.url, first.url);
  const forSet = (owner: string, query = {}) =>
    call("GET", "/api/gallery", owner, {
      query: { type: "image", set: set.id, limit: "1", ...query },
    });
  const firstPage = (await forSet("album-owner")).payload;
  const nextPage = (await forSet("album-owner", { cursor: firstPage.nextCursor })).payload;
  assert.deepEqual(
    [...firstPage.items, ...nextPage.items].map(({ id }) => id),
    [first.id, last.id],
  );
  assert.deepEqual((await forSet("another-owner")).payload.items, []);
});

test("Reddit video imports the packaged MP4 or falls back to the stream with sound", async (t) => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
  } catch {
    return t.skip("ffmpeg unavailable");
  }
  const file = path.join(temporary, "post.mp4");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=64x64:r=12:d=0.5",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=44100:duration=0.5",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    "-shortest",
    file,
  ]);
  const videoPath = "/packaged/clip/dl/m2-res_360p.mp4?m=DASHPlaylist.mpd&v=1";
  const directPath = "/vid/direct/360.mp4";
  const hls = "/hls/clip/";
  for (const [track, stream] of [
    ["picture", "v"],
    ["sound", "a"],
  ]) {
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-i",
      file,
      "-map",
      `0:${stream}:0`,
      "-c",
      "copy",
      "-hls_segment_type",
      "fmp4",
      "-hls_flags",
      "single_file",
      "-hls_playlist_type",
      "vod",
      "-hls_segment_filename",
      path.join(temporary, `${track}.mp4`),
      path.join(temporary, `${track}.m3u8`),
    ]);
  }
  const track = (name: string, type: string) =>
    new Response(fs.readFileSync(path.join(temporary, name)), {
      headers: { "content-type": type },
    });
  const bytes = fs.readFileSync(file);
  const redlib = fakeRedlib({
    "/comments/direct": page("Direct Video", `<video src="${directPath}" controls></video>`),
    [directPath]: new Response(bytes, { headers: { "content-type": "video/mp4" } }),
    "/comments/clip": page(
      "Birdsong",
      `<video><source src="/hls/clip/HLSPlaylist.m3u8" type="application/vnd.apple.mpegurl">
      <source src="${videoPath.replace("&", "&#38;")}" type="video/mp4"></video>`,
    ),
    [videoPath]: new Response(fs.readFileSync(file), { headers: { "content-type": "video/mp4" } }),
    "/comments/stream": page(
      "Stream",
      `<video><source src="${hls}master.m3u8" type="application/vnd.apple.mpegurl">
      <source src="/packaged/stream/unavailable.mp4" type="video/mp4"></video>`,
    ),
    "/packaged/stream/unavailable.mp4": new Response(null, { status: 403 }),
    [hls + "master.m3u8"]: new Response(`#EXTM3U
#EXT-X-MEDIA:URI="sound.m3u8",TYPE=AUDIO,GROUP-ID="sound"
#EXT-X-STREAM-INF:BANDWIDTH=250000,AUDIO="sound"
picture.m3u8
`),
    [hls + "picture.m3u8"]: track("picture.m3u8", "application/vnd.apple.mpegurl"),
    [hls + "sound.m3u8"]: track("sound.m3u8", "application/vnd.apple.mpegurl"),
    [hls + "picture.mp4"]: track("picture.mp4", "video/mp4"),
    [hls + "sound.mp4"]: track("sound.mp4", "audio/mp4"),
  });
  const result = await importRedditPost("https://redd.it/clip", "acct", { fetch: redlib.fetch });
  assert.deepEqual(redlib.asked, [
    "https://redlib.example.test/comments/clip",
    `https://redlib.example.test${videoPath}`,
  ]);
  assert.deepEqual(result.failed, []);
  const [item] = result.items;
  assert.equal(item.type, "video");
  assert.ok(item.durationMs! > 0);
  assert.deepEqual(item.source, { url: "https://www.reddit.com/comments/clip", title: "Birdsong" });
  const directResult = await importRedditPost("https://redd.it/direct", "direct-owner", {
    fetch: redlib.fetch,
  });
  const [direct] = directResult.items;
  assert.equal(direct.type, "video");
  assert.equal(direct.source!.title, "Direct Video");
  const { filename, subfolder } = mediaParams(direct.url)!;
  assert.deepEqual(fs.readFileSync(mediaFile(filename, subfolder)!), bytes);
  const stream = await importRedditPost("https://redd.it/stream", "stream-owner", {
    fetch: redlib.fetch,
  });
  const [imported] = stream.items;
  const saved = mediaParams(imported.url)!;
  assert.equal(imported.type, "video");
  assert.equal(imported.source!.title, "Stream");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-xerror",
    "-i",
    mediaFile(saved.filename, saved.subfolder)!,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0",
    "-f",
    "null",
    "-",
  ]);
});

test("Redlib inspection recognises Comfy metadata and import retains the original bytes", async () => {
  const png = await sharp({ create: { width: 24, height: 16, channels: 3, background: "orange" } })
    .png()
    .toBuffer();
  const embedded = withPngText(
    png,
    "prompt",
    JSON.stringify({
      1: { class_type: "CLIPTextEncode", inputs: { text: "A glass lighthouse" } },
      2: { class_type: "KSampler", inputs: { positive: ["1", 0], steps: 8 } },
    }),
  );
  const redlib = fakeRedlib({
    "/comments/metadata": page("Lighthouse", '<a href="/img/metadata.png"><img/></a>').replace(
      "<!-- POST MEDIA -->",
      '<a class="post_author moderator" href="/user/Keeper-1">u/Keeper-1</a><!-- POST MEDIA -->',
    ),
    "/img/metadata.png": () => new Response(embedded, { headers: { "content-type": "image/png" } }),
    "/comments/ordinary": page("Plain photo", '<a href="/img/plain.jpeg"><img/></a>'),
    "/img/plain.jpeg": await picture("#112233"),
  });
  const link = "https://redd.it/metadata";
  const call = setupRoutes(redlib.fetch, async () => {
    assert.fail("An embedded prompt already describes the image");
  });
  const inspect = (checkMetadata: boolean) =>
    call("POST", "/api/gallery/import/reddit/inspect", "metadata-owner", {
      body: { url: link, checkMetadata },
    });
  assert.deepEqual((await inspect(false)).payload, {
    ok: true,
    author: "Keeper-1",
    images: 1,
    videos: 0,
    recreatable: true,
    metadata: "unavailable",
    checked: 0,
  });
  assert.deepEqual(redlib.asked, ["https://redlib.example.test/comments/metadata"]);
  assert.deepEqual((await inspect(true)).payload, {
    ok: true,
    author: "Keeper-1",
    images: 1,
    videos: 0,
    recreatable: true,
    metadata: "present",
    checked: 1,
  });
  assert.deepEqual(
    (await call("GET", "/api/gallery", "metadata-owner", { query: { uploads: "1" } })).payload
      .items,
    [],
  );
  assert.equal(
    (
      await inspectRedditPost("https://redd.it/ordinary", {
        fetch: redlib.fetch,
        checkMetadata: true,
      })
    ).metadata,
    "not-found",
  );
  assert.deepEqual(
    await call("POST", "/api/gallery/import/reddit/recreate", undefined, { body: { url: link } }),
    { status: 200, payload: { prompt: "A glass lighthouse" } },
  );
  const {
    items: [saved],
  } = await importRedditPost(link, "metadata-owner", { fetch: redlib.fetch });
  assert.equal(saved.prompt, "A glass lighthouse");
  assert.equal(saved.settings!.steps, 8);
  const { filename, subfolder } = mediaParams(saved.url)!;
  assert.deepEqual(fs.readFileSync(mediaFile(filename, subfolder)!), embedded);
});

test("Reddit Recreate describes only an attached single image for accounts with Prompt Assistant", async () => {
  const bytes = await picture("#335577");
  const redlib = fakeRedlib({
    "/comments/one": page("Ridges", '<a href="/img/one.jpeg"><img/></a>'),
    "/comments/many": page(
      "A gallery",
      '<figure><a href="/img/one.jpeg"></a></figure><figure><a href="/img/two.jpeg"></a></figure>',
    ),
    "/img/one.jpeg": bytes,
  });
  const account = {
    userId: "reddit-recreate",
    role: "user",
    authenticated: true,
    features: { promptAssistant: true },
  };
  let descriptions = 0;
  const call = setupRoutes(redlib.fetch, async (viewer, image) => {
    descriptions++;
    assert.strictEqual(viewer, account);
    assert.deepEqual(image.bytes, bytes);
    assert.equal(image.mime, "image/jpeg");
    return { prompt: "Blue ridges at sunrise" };
  });
  const recreate = (url: string, viewer: RouteAccount = account) =>
    call("POST", "/api/gallery/import/reddit/recreate", viewer, { body: { url } });
  assert.equal((await recreate("https://redd.it/one", { ...account, features: {} })).status, 403);
  assert.deepEqual(redlib.asked, []);
  await assert.rejects(recreate("https://redd.it/many"), /one downloadable image/);
  assert.deepEqual(await recreate("https://redd.it/one"), {
    status: 200,
    payload: { prompt: "Blue ridges at sunrise" },
  });
  assert.equal(descriptions, 1);
  assert.deepEqual(
    (await call("GET", "/api/gallery", account.userId, { query: { uploads: "1" } })).payload.items,
    [],
  );
});

test("a post without images says so", async () => {
  const redlib = fakeRedlib({ "/comments/text": page("Just words", "") });
  await assert.rejects(
    importRedditPost("https://reddit.com/comments/text", "", { fetch: redlib.fetch }),
    /has no images/,
  );
});

test("only Reddit links are taken, and nothing is fetched beyond Redlib", async () => {
  const redlib = fakeRedlib({
    "/comments/away": new Response(null, {
      status: 302,
      headers: { location: "http://169.254.169.254/latest/meta-data" },
    }),
    "/comments/awaystream": page(
      "External Stream",
      '<video><source src="/hls/away/master.m3u8"></video>',
    ),
    "/hls/away/master.m3u8": new Response(
      "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=250000\nhttps://example.com/video.m3u8\n",
    ),
  });
  for (const link of [
    "https://example.com/r/pics/comments/abc/",
    "https://i.redd.it.example.com/comments/abc",
    "file:///etc/passwd",
  ])
    await assert.rejects(
      importRedditPost(link, "", { fetch: redlib.fetch }),
      /Only Reddit post links|link to a Reddit post/,
    );
  await assert.rejects(
    importRedditPost("https://redd.it/away", "", { fetch: redlib.fetch }),
    /somewhere else/,
  );
  await assert.rejects(
    importRedditPost("https://redd.it/awaystream", "", { fetch: redlib.fetch }),
    /unsupported video playlist/,
  );
  assert.deepEqual(redlib.asked, [
    "https://redlib.example.test/comments/away",
    "https://redlib.example.test/comments/awaystream",
    "https://redlib.example.test/hls/away/master.m3u8",
  ]);
});
