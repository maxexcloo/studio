import "./fixtures/local-worker.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import sharp from "sharp";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-references-"));
process.env.STUDIO_DATA_DIR = temporary;
const referenceAssets = await import(`./references.js?test=${Date.now()}`);
const { pageGallery } = await import("./gallery/store.js");
const upload = async (...args) => (await referenceAssets.saveUpload(...args)).asset;

test("an upload becomes its owner's uploaded gallery image, listed only under Uploads", async () => {
  const buffer = await sharp({
    create: { width: 32, height: 24, channels: 3, background: "#223344" },
  })
    .png()
    .toBuffer();
  const input = { buffer, name: "sample.png", mime: "image/png" };
  const copies = await Promise.all([
    referenceAssets.saveUpload(input),
    referenceAssets.saveUpload(input),
  ]);
  assert.equal(copies.filter(({ added }) => added).length, 1);
  assert.equal(copies[0].asset.id, copies[1].asset.id);
  const { item, asset } = copies[0];
  assert.equal(item.uploaded, true);
  assert.equal(item.status, "done");
  assert.equal(asset.source, "upload");
  assert.equal(asset.name, "sample.png");
  assert.equal(asset.galleryItemId, item.id);
  assert.equal(asset.width, 32);
  assert.equal(asset.height, 24);
  assert.equal(
    pageGallery({}).items.some((listed) => listed.id === item.id),
    false,
  );
  assert.deepEqual(
    pageGallery({ uploads: true }).items.map((listed) => listed.id),
    [item.id],
  );
  assert.deepEqual(
    (await referenceAssets.bytesForReferenceAccount(undefined, asset.id)).buffer,
    buffer,
  );
  assert.deepEqual(
    (await referenceAssets.bytesForReferenceAccount(undefined, item.id)).buffer,
    buffer,
    "a reference saved with the upload's own id still resolves",
  );
  assert.equal((await upload({ buffer, name: "again.png", mime: "image/png" })).id, asset.id);
});

test("uploaded images and byte reads are limited to their account owner", async () => {
  const buffer = await sharp({
    create: { width: 20, height: 18, channels: 3, background: "#456789" },
  })
    .png()
    .toBuffer();
  const ownerA = { studioAccount: { userId: "account-a", role: "user" } };
  const assetA = await upload({ buffer, name: "same.png", mime: "image/png" }, "account-a");
  const assetB = await upload({ buffer, name: "same.png", mime: "image/png" }, "account-b");

  assert.notEqual(assetA.id, assetB.id, "identical bytes do not join two users' uploads");
  assert.equal(referenceAssets.referenceExistsForAccount(ownerA.studioAccount, assetA.id), true);
  assert.equal(referenceAssets.referenceExistsForAccount(ownerA.studioAccount, assetB.id), false);
  await assert.rejects(
    referenceAssets.bytesForReferenceAccount(ownerA.studioAccount, assetB.id),
    /no longer in the gallery/,
  );
});

test("text tools share a prepared still for the same result, account and rendition", async () => {
  const save = async (background) => {
    const buffer = await sharp({ create: { width: 750, height: 500, channels: 3, background } })
      .png()
      .toBuffer();
    return (await referenceAssets.saveUpload({ buffer, name: "still.png", mime: "image/png" }))
      .item;
  };
  const item = await save("#4b5382");
  const upscale = await save("#a06424");
  const withUpscale = { ...item, upscale: { ...upscale, status: "done" } };
  const original = referenceAssets.smallImage(item);
  assert.equal(referenceAssets.smallImage({ ...item }), original);
  assert.notEqual(referenceAssets.smallImage({ ...item, ownerId: "other" }), original);
  assert.equal(await referenceAssets.smallImage(item, true), null);
  const image = await original;
  const variant = await referenceAssets.smallImage(withUpscale, true);
  assert.equal(image.mime, "image/jpeg");
  assert.equal((await sharp(Buffer.from(image.data, "base64")).metadata()).width, 512);
  assert.notEqual(variant.data, image.data);
  assert.equal(await referenceAssets.smallImage(withUpscale), image);
});

test("an unseen Dream result is its owner's reference, as Dream animates it", async () => {
  const buffer = await sharp({
    create: { width: 12, height: 12, channels: 3, background: "#abcdef" },
  })
    .png()
    .toBuffer();
  const { item } = await referenceAssets.saveUpload(
    { buffer, name: "dream.png", mime: "image/png" },
    "dreamer",
  );
  item.dream = { state: "unseen" };
  const owner = { userId: "dreamer", role: "user" };
  assert.equal(referenceAssets.referenceAssetForAccount(owner, item.id).galleryItemId, item.id);
  assert.equal(
    referenceAssets.referenceExistsForAccount({ userId: "someone", role: "user" }, item.id),
    false,
  );
});

test("a multipart upload streams to disk and its temporary file is moved into place", async () => {
  const image = await sharp({
    create: { width: 16, height: 16, channels: 3, background: "#654321" },
  })
    .png()
    .toBuffer();
  const boundary = "studio-upload-boundary";
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="streamed.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    image,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const req = Object.assign(Readable.from([body]), {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  });
  const upload = await referenceAssets.readMultipartUpload(req);
  assert.equal(upload.buffer, undefined, "the upload is not held in memory");
  assert.deepEqual(fs.readFileSync(upload.file), image);
  const { asset } = await referenceAssets.saveUpload(upload, "account-s");
  assert.equal(fs.existsSync(upload.file), false);
  const owner = { studioAccount: { userId: "account-s", role: "user" } };
  assert.deepEqual(
    (await referenceAssets.bytesForReferenceAccount(owner.studioAccount, asset.id)).buffer,
    image,
  );
});

test("non-image uploads are rejected", async () => {
  await assert.rejects(() =>
    upload({
      buffer: Buffer.from("not an image"),
      name: "fake.png",
      mime: "image/png",
    }),
  );
});

test("staging resizes every slot before upload, keeps originals, and reuses content-named copies", async (t) => {
  const source = await sharp({
    create: {
      width: 3000,
      height: 4000,
      channels: 4,
      background: { r: 30, g: 60, b: 90, alpha: 0.4 },
    },
  })
    .png()
    .toBuffer();
  const asset = await upload({
    buffer: source,
    name: "portrait.png",
    mime: "image/png",
  });
  const uploads = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const file = init.body.get("image");
    uploads.push({ name: file.name, buffer: Buffer.from(await file.arrayBuffer()) });
    return new Response(JSON.stringify({ name: file.name }), {
      headers: { "content-type": "application/json" },
    });
  });
  const refs = [
    { slot: "start", assetId: asset.id },
    { slot: "reference", assetId: asset.id },
  ];
  const generation = { family: "sdxl", width: 1024, height: 1024 };
  const staged = await referenceAssets.stageReferenceAssetsForAccount("primary", undefined, refs, {
    generation,
  });
  assert.equal(staged.length, 2);
  assert.equal(staged[0].comfyName, staged[1].comfyName, "content-named resized uploads");
  for (const item of staged) {
    assert.equal(item.temporary, undefined);
    assert.ok(item.width * item.height <= 1024 ** 2);
    assert.equal(item.width % 8, 0);
    assert.equal(item.height % 8, 0);
  }
  assert.ok((await sharp(uploads[0].buffer).metadata()).hasAlpha);
  assert.deepEqual(
    (await referenceAssets.bytesForReferenceAccount(undefined, asset.id)).buffer,
    source,
  );

  const off = await referenceAssets.stageReferenceAssetsForAccount(
    "primary",
    undefined,
    refs.slice(0, 1),
    {
      generation: { ...generation, autoResizeInputs: false },
    },
  );
  assert.equal(off[0].temporary, undefined);
  assert.deepEqual(uploads.at(-1).buffer, source);
  await referenceAssets.stageReferenceAssetsForAccount("primary", undefined, refs.slice(0, 1));
  assert.deepEqual(uploads.at(-1).buffer, source, "upscale operations keep full resolution");

  await referenceAssets.stageReferenceAssetsForAccount("primary", undefined, refs, {
    generation: { ...generation, inpaint: { mask: "painted" } },
  });
  assert.deepEqual(
    uploads.at(-2).buffer,
    source,
    "inpaint source and mask retain their coordinate system",
  );
  assert.notDeepEqual(uploads.at(-1).buffer, source, "additional references still resize");
  const owned = await referenceAssets.stageReferenceAssetsForAccount("primary", undefined, refs, {
    generation,
    unique: true,
  });
  assert.notEqual(owned[0].comfyName, owned[1].comfyName, "an owner's run gets its own copies");
  assert.equal(owned[0].temporary, true);
});

test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

test("a video's last frame is referenced only by its owner and only for finished videos", async () => {
  const { forgetGalleryItems, putGalleryItems } = await import("./gallery/store.js");
  const owner = { studioAccount: { userId: "account-a", role: "user" } };
  const other = { studioAccount: { userId: "account-b", role: "user" } };
  const items = [
    {
      id: "extend-video",
      ownerId: "account-a",
      type: "video",
      status: "done",
      url: "/images/extend.mp4",
      outputName: "extend.mp4",
      createdAt: "2026-01-01T00:00:00Z",
    },
    {
      id: "extend-image",
      ownerId: "account-a",
      type: "image",
      status: "done",
      url: "/images/extend.png",
      createdAt: "2026-01-01T00:00:00Z",
    },
  ];
  putGalleryItems(items);
  try {
    const asset = referenceAssets.referenceAssetForAccount(owner.studioAccount, "extend-video", {
      frame: "last",
    });
    assert.match(asset.id, /^gallery:.+:last-frame$/);
    assert.equal(asset.mime, "image/png");
    assert.equal(asset.name, "extend last frame.png");
    assert.equal(asset.galleryItemId, "extend-video");
    assert.throws(
      () =>
        referenceAssets.referenceAssetForAccount(other.studioAccount, "extend-video", {
          frame: "last",
        }),
      /no longer in the gallery/,
    );
    assert.throws(
      () =>
        referenceAssets.referenceAssetForAccount(owner.studioAccount, "extend-image", {
          frame: "last",
        }),
      /no longer in the gallery/,
    );
    assert.throws(
      () => referenceAssets.referenceAssetForAccount(owner.studioAccount, "extend-video"),
      /no longer in the gallery/,
      "a video is never a plain image reference",
    );
    await assert.rejects(
      referenceAssets.bytesForReferenceAccount(other.studioAccount, asset.id),
      /no longer in the gallery/,
    );
  } finally {
    forgetGalleryItems(items);
  }
});

test("a video upload is an uploaded gallery video, used by its first frame and read by its poster", async (t) => {
  const encoder = "ffmpeg";
  try {
    execFileSync(encoder, ["-version"], { stdio: "ignore" });
  } catch {
    return t.skip("ffmpeg is not installed");
  }
  const clip = path.join(temporary, "clip.mp4");
  execFileSync(encoder, [
    ...["-hide_banner", "-loglevel", "error", "-f", "lavfi"],
    ...["-i", "testsrc=size=64x48:rate=12:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p"],
    clip,
  ]);
  const buffer = fs.readFileSync(clip);
  // As a multipart upload leaves it: a temporary file, moved into place.
  const uploaded = path.join(temporary, "uploaded.mp4");
  fs.copyFileSync(clip, uploaded);
  const { item, asset } = await referenceAssets.saveUpload(
    { file: uploaded, name: "clip.mp4", mime: "video/mp4" },
    "account-v",
  );
  assert.equal(fs.existsSync(uploaded), false);
  assert.equal(item.size, buffer.length);
  assert.equal(item.type, "video");
  assert.equal(item.uploaded, true);
  assert.equal(item.mime, "video/mp4");
  assert.match(item.outputName, /\.mp4$/);
  assert.deepEqual([item.width, item.height], [64, 48]);
  assert.ok(item.durationMs >= 900);
  assert.match(asset.id, /^gallery:.+:frame-0$/);
  assert.equal(asset.mime, "image/png");
  const owner = { studioAccount: { userId: "account-v", role: "user" } };
  const frame = await referenceAssets.bytesForReferenceAccount(owner.studioAccount, asset.id);
  assert.equal(frame.buffer.readUInt32BE(0), 0x89504e47, "the reference is the frame as a PNG");
  const still = await referenceAssets.galleryStill(item);
  assert.deepEqual([...still.subarray(0, 3)], [0xff, 0xd8, 0xff], "captions read its JPEG poster");
  await assert.rejects(
    referenceAssets.saveUpload({ buffer: buffer.subarray(0, 64), name: "cut.mp4" }, "account-v"),
    /can't be read/,
  );
});

test("a video started from the account's own photo names that photo; Extend and others' photos don't", async () => {
  const { forgetGalleryItems, putGalleryItems } = await import("./gallery/store.js");
  const items = [
    {
      id: "animated-photo",
      ownerId: "account-a",
      type: "image",
      status: "done",
      url: "/images/animated.png",
      createdAt: "2026-01-01T00:00:00Z",
    },
    {
      id: "animated-video",
      ownerId: "account-a",
      type: "video",
      status: "done",
      url: "/images/animated.mp4",
      outputName: "animated.mp4",
      createdAt: "2026-01-01T00:00:00Z",
    },
  ];
  putGalleryItems(items);
  const job = (ownerId, assetId, kind = "video") => ({
    ownerId,
    input: { kind, referenceAssets: [{ assetId, slot: "image" }] },
  });
  try {
    const owner = { userId: "account-a", role: "user" };
    const photo = referenceAssets.referenceAssetForAccount(owner, "animated-photo").id;
    const frame = referenceAssets.referenceAssetForAccount(owner, "animated-video", {
      frame: "last",
    }).id;
    assert.equal(referenceAssets.animatedPhoto(job("account-a", photo))?.id, "animated-photo");
    assert.equal(referenceAssets.animatedPhoto(job("account-a", frame)), null, "Extend");
    assert.equal(referenceAssets.animatedPhoto(job("account-b", photo)), null, "another's photo");
    assert.equal(referenceAssets.animatedPhoto(job("account-a", photo, "image")), null, "an edit");
  } finally {
    forgetGalleryItems(items);
  }
});
