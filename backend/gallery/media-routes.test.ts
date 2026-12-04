import assert from "node:assert/strict";
import { execFileSync, fork, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { listedRecord } from "./records.ts";

// The real server with Studio media storage: how long a browser may keep each kind of media.
const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-media-routes-"));
const media = path.join(dataDir, "media", "studio");
fs.mkdirSync(media, { recursive: true });
await sharp({ create: { width: 900, height: 900, channels: 3, background: "#a37" } })
  .png()
  .toFile(path.join(media, "still.png"));
const encoder = "ffmpeg";
let canEncode = true;
try {
  execFileSync(encoder, [
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x240:rate=24",
    "-t",
    "1",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    path.join(media, "clip.mp4"),
  ]);
  // With its index first, as Studio saves generated videos.
  execFileSync(encoder, [
    "-loglevel",
    "error",
    "-i",
    path.join(media, "clip.mp4"),
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    path.join(media, "ready.mp4"),
  ]);
  // VP9 in WebM: iOS Safari can't be relied on to play it.
  execFileSync(encoder, [
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x240:rate=24",
    "-t",
    "1",
    "-c:v",
    "libvpx-vp9",
    "-deadline",
    "realtime",
    path.join(media, "clip.webm"),
  ]);
} catch {
  canEncode = false;
}
let server: ReturnType<typeof fork> | undefined;
let base = "";

test.before(async () => {
  const child = (server = fork(path.join(here, "index.ts"), [], {
    cwd: path.join(here, ".."),
    env: {
      ...process.env,
      PORT: "0",
      HOST: "127.0.0.1",
      STUDIO_WORKERS: JSON.stringify([
        {
          id: "primary",
          url: "http://127.0.0.1:1",
          capabilities: ["image", "video", "upscale", "models"],
        },
      ]),
      STUDIO_DATA_DIR: dataDir,
      STUDIO_ENV_FILE: path.join(dataDir, ".env"),
    },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  }));
  let errors = "";
  child.stderr!.on("data", (chunk) => {
    errors += chunk;
  });
  const message = await new Promise<{ url: string }>((resolve, reject) => {
    child.on("message", resolve);
    child.on("exit", (code) => reject(new Error(`The server exited (${code}): ${errors}`)));
  });
  base = message.url.replace("localhost", "127.0.0.1");
});

test.after(async () => {
  const child = server;
  const exited =
    child?.exitCode === null ? new Promise((resolve) => child.once("exit", resolve)) : null;
  server?.kill("SIGTERM");
  await exited;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// fetch() marks a conditional request no-cache, which a server must answer in full; a browser's revalidation is plain.
const revalidate = (url: string, etag: string | null) =>
  new Promise((resolve, reject) => {
    http
      .get(url, { headers: { "if-none-match": etag! } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      })
      .on("error", reject);
  });
const address = (route: string, filename: string, extra = "") =>
  `${base}/comfy/${route}?${new URLSearchParams({ filename, subfolder: "studio", type: "media" })}${extra}`;

test("a Studio media original is cached for good and answers a revalidation with 304", async () => {
  const response = await fetch(address("view", "still.png"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, max-age=31536000, immutable");
  const etag = response.headers.get("etag");
  assert.ok(etag);
  assert.equal(await revalidate(address("view", "still.png"), etag), 304);
});

test("a Studio media thumbnail is kept a week, then revalidated by its ETag", async () => {
  const response = await fetch(address("thumb", "still.png", "&v=abc"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.equal(
    response.headers.get("cache-control"),
    "private, max-age=604800, stale-while-revalidate=2592000",
  );
  assert.equal(
    await revalidate(address("thumb", "still.png", "&v=abc"), response.headers.get("etag")),
    304,
  );
});

test("the viewer's display copy is a WebP of the whole picture, cached like a thumbnail", async () => {
  const response = await fetch(address("thumb", "still.png", "&size=display&v=abc"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.equal(
    response.headers.get("cache-control"),
    "private, max-age=604800, stale-while-revalidate=2592000",
  );
  const display = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
  const thumbnail = await sharp(
    Buffer.from(await (await fetch(address("thumb", "still.png", "&v=abc"))).arrayBuffer()),
  ).metadata();
  assert.deepEqual(
    [display.width, display.height],
    [900, 900],
    "under its cap, the original's own size",
  );
  assert.deepEqual([thumbnail.width, thumbnail.height], [512, 512]);
  assert.equal(
    await revalidate(
      address("thumb", "still.png", "&size=display&v=abc"),
      response.headers.get("etag"),
    ),
    304,
  );
});

test(
  "a video's thumbnail address gives its poster, so small views show a picture",
  { skip: !canEncode },
  async () => {
    const video = new URL(address("view", "clip.mp4", "&v=abc"));
    const item = listedRecord({ type: "video", url: video.pathname + video.search } as {
      type: string;
      url: string;
      thumbnailUrl: string;
    });
    const response = await fetch(new URL(item.thumbnailUrl, video));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.equal(
      response.headers.get("cache-control"),
      "private, max-age=604800, stale-while-revalidate=2592000",
    );
    const preview = await fetch(address("video-preview", "clip.mp4"));
    assert.equal(preview.status, 200);
    assert.equal(
      preview.headers.get("cache-control"),
      "private, max-age=604800, stale-while-revalidate=2592000",
    );
  },
);

test(
  "a tile plays an original that plays everywhere until its preview is ready",
  { skip: !canEncode },
  async () => {
    const first = await fetch(address("video-preview", "ready.mp4"));
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "private, no-cache");
    const original = fs.readFileSync(path.join(media, "ready.mp4"));
    assert.ok(Buffer.from(await first.arrayBuffer()).equals(original));
    let preview: Response | undefined;
    for (let tries = 0; tries < 100; tries += 1) {
      preview = await fetch(address("video-preview", "ready.mp4"));
      if (preview.headers.get("cache-control") !== "private, no-cache") break;
      await preview.arrayBuffer();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(preview);
    assert.equal(
      preview.headers.get("cache-control"),
      "private, max-age=604800, stale-while-revalidate=2592000",
    );
    assert.ok(!Buffer.from(await preview.arrayBuffer()).equals(original));
  },
);

// The top-level MP4 boxes in order, to see whether the index (moov) comes before the media (mdat).
const boxes = (bytes: Buffer) => {
  const names = [];
  for (let at = 0; at + 8 <= bytes.length; at += bytes.readUInt32BE(at))
    names.push(bytes.toString("latin1", at + 4, at + 8));
  return names;
};

test(
  "the viewer plays an iOS-safe MP4 with its index first, in byte ranges",
  { skip: !canEncode },
  async () => {
    const original = await fetch(address("view", "clip.mp4"), { headers: { Range: "bytes=0-1" } });
    assert.equal(original.status, 206, "iOS Safari plays only video it can fetch in ranges");
    assert.equal(original.headers.get("accept-ranges"), "bytes");
    assert.equal(original.headers.get("content-type"), "video/mp4");
    assert.equal((await original.arrayBuffer()).byteLength, 2);
    for (const name of ["clip.mp4", "clip.webm"]) {
      const play = address("video-preview", name, "&format=play");
      const range = await fetch(play, { headers: { Range: "bytes=0-1" } });
      assert.equal(range.status, 206);
      assert.equal(range.headers.get("accept-ranges"), "bytes");
      assert.equal(range.headers.get("content-type"), "video/mp4");
      assert.equal((await range.arrayBuffer()).byteLength, 2);
      const bytes = Buffer.from(await (await fetch(play)).arrayBuffer());
      const order = boxes(bytes);
      assert.ok(order.indexOf("moov") < order.indexOf("mdat"), `${name}: ${order}`);
      const file = path.join(dataDir, `played-${name}.mp4`);
      fs.writeFileSync(file, bytes);
      const report = spawnSync(encoder, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr;
      assert.match(
        report,
        /Video: h264 \((?:Constrained Baseline|Baseline|Main|High)\)[^\n]*yuv420p/,
      );
    }
  },
);
