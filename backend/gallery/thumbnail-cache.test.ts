import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import sharp from "sharp";

import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-thumbs-");
process.env.STUDIO_WORKERS = JSON.stringify(
  ["primary", "secondary"].map((id) => ({
    id,
    name: id,
    url: `http://${id}.test`,
    capabilities: ["image"],
  })),
);
const { getThumbnail, sweepThumbnails, warmThumbnail } = await import("./thumbnails.ts");

const dir = temporaryFolder("studio-thumb-cache-");

const hour = 60 * 60 * 1000;
function thumbnail(name: string, bytes: number, usedHoursAgo: number, now: number) {
  const file = path.join(dir, `${name}.webp`);
  fs.writeFileSync(file, Buffer.alloc(bytes));
  const when = new Date(now - usedHoursAgo * hour);
  fs.utimesSync(file, when, when);
  return file;
}

test("an oversized cache loses the thumbnails used longest ago, down to 80%", async () => {
  const now = Date.now();
  for (let index = 0; index < 10; index += 1) thumbnail(`old-${index}`, 1000, 100 - index, now);
  const result = await sweepThumbnails({ dir, limitBytes: 6000, now });
  assert.equal(result.removed, 6, "10 kB down to 4.8 kB takes six of the ten");
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    "old-6.webp",
    "old-7.webp",
    "old-8.webp",
    "old-9.webp",
  ]);
  assert.equal(result.totalBytes, 4000);
});

test("thumbnails served recently stay, even when the cache is still over", async () => {
  for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name));
  const now = Date.now();
  thumbnail("stale", 1000, 48, now);
  thumbnail("on-screen-1", 1000, 0.05, now);
  thumbnail("on-screen-2", 1000, 0.1, now);
  const result = await sweepThumbnails({ dir, limitBytes: 1000, now });
  assert.equal(result.removed, 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["on-screen-1.webp", "on-screen-2.webp"]);
});

test("a cache under its cap, or none at all, is left alone", async () => {
  assert.equal((await sweepThumbnails({ dir, limitBytes: 1e9 })).removed, 0);
  assert.equal(
    (await sweepThumbnails({ dir: path.join(dir, "missing"), limitBytes: 1 })).removed,
    0,
  );
  fs.writeFileSync(path.join(dir, "notes.txt"), Buffer.alloc(5000));
  assert.equal(
    (await sweepThumbnails({ dir, limitBytes: 2000, now: Date.now() })).removed,
    0,
    "only thumbnails count, and these are in use",
  );
  assert.equal(fs.existsSync(path.join(dir, "notes.txt")), true);
});

test("remote thumbnails share builds only when the worker and file match", async (context) => {
  const source = (width: number) =>
    sharp({ create: { width, height: 20, channels: 3, background: "#abc" } })
      .png()
      .toBuffer();
  const images: Record<string, Buffer<ArrayBuffer>> = {
    "primary.test": await source(21),
    "secondary.test": await source(22),
  };
  const fetches = context.mock.method(globalThis, "fetch", async (url: string) => {
    const address = new URL(url);
    assert.equal(address.searchParams.get("filename"), "same.png");
    return new Response(images[address.hostname]);
  });
  const get = (worker: string) => getThumbnail("same.png", "studio", "output", "thumb", worker);
  const warmed = warmThumbnail("same.png", "studio", "output", "thumb", "primary");
  const [primary, secondary] = await Promise.all([get("primary"), get("secondary")]);
  assert.equal((await warmed)!.etag, primary!.etag);
  assert.equal(fetches.mock.callCount(), 2);
  assert.equal((await sharp(primary!.file).metadata()).width, 21);
  assert.equal((await sharp(secondary!.file).metadata()).width, 22);

  images["primary.test"] = await source(23);
  const replaced = await get("primary");
  assert.equal((await sharp(replaced!.file).metadata()).width, 23);
  assert.equal(fs.existsSync(primary!.file), false);
  assert.equal(fs.existsSync(secondary!.file), true);
});
