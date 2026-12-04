import assert from "node:assert/strict";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-inpaint-runtime-");
const { inpaintFiles, inpaintGeometry, maskBounds, maskBufferFromDataUrl, radianceMask } =
  await import("./inpaint.ts");

test("mask bounds find the painted pixels and ignore faint brush edges", () => {
  const width = 10;
  const data = new Uint8Array(width * 8);
  assert.equal(maskBounds(data, width, 8), null);
  data[2 * width + 3] = 255;
  data[5 * width + 6] = 200;
  data[7 * width + 9] = 10;
  assert.deepEqual(maskBounds(data, width, 8), { x: 3, y: 2, width: 4, height: 4 });
});

test("the crop grows the painted area by context, stays inside the image and snaps to 16", () => {
  const { box, work } = inpaintGeometry({
    imageWidth: 2048,
    imageHeight: 1536,
    bounds: { x: 1900, y: 40, width: 100, height: 120 },
    targetPixels: 1024 * 1024,
  });
  assert.deepEqual(
    box,
    { x: 1536, y: 0, width: 512, height: 512 },
    "at least 512 a side, pushed back inside the right and top edges",
  );
  assert.equal(work.width % 16, 0);
  assert.equal(work.height % 16, 0);
  assert.ok(
    Math.abs(work.width * work.height - 1024 * 1024) < 1024 * 1024 * 0.05,
    "sampled at the picked pixel count",
  );

  const big = inpaintGeometry({
    imageWidth: 1024,
    imageHeight: 1024,
    bounds: { x: 100, y: 100, width: 700, height: 700 },
    targetPixels: 1024 * 1024,
  });
  assert.deepEqual(
    big.box,
    { x: 0, y: 0, width: 1024, height: 1024 },
    "a mask over most of the picture works on all of it",
  );

  const small = inpaintGeometry({
    imageWidth: 400,
    imageHeight: 300,
    bounds: { x: 10, y: 10, width: 20, height: 20 },
    targetPixels: 1024 * 1024,
  });
  assert.deepEqual(
    small.box,
    { x: 0, y: 0, width: 400, height: 300 },
    "an image smaller than the minimum context is used whole",
  );
});

test("only a PNG data URL is read as a mask", () => {
  assert.throws(() => maskBufferFromDataUrl("data:image/jpeg;base64,AAAA"), /didn't come through/);
  assert.equal(maskBufferFromDataUrl("data:image/png;base64,AAAA").length, 3);
});

test("the files: an exact crop, a hard grown sampling mask and a feathered stitch mask", async () => {
  const sharp = (await import("sharp")).default;
  const width = 1600;
  const height = 1200;
  // A left-to-right gradient, so the crop's position can be read back from its pixels.
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      rgb.fill(Math.floor((x / width) * 255), (y * width + x) * 3, (y * width + x) * 3 + 3);
  const source = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  const maskRaw = Buffer.alloc(width * height);
  for (let y = 400; y < 600; y += 1) {
    maskRaw.fill(255, y * width + 1000, y * width + 1200);
    maskRaw[y * width + 1000] = 128; // A soft brush edge
  }
  const mask = await sharp(maskRaw, { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();

  const files = await inpaintFiles(sharp, source, mask, {
    targetPixels: 1024 * 1024,
    feather: 0.4,
  });
  assert.ok(files);
  assert.deepEqual(files.box, { x: 844, y: 244, width: 512, height: 512 });
  const crop = await sharp(files.crop).metadata();
  assert.deepEqual([crop.width, crop.height], [files.work.width, files.work.height]);
  const { data: cropLeft } = await sharp(files.crop)
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.ok(
    Math.abs(cropLeft[0] - Math.floor((files.box.x / width) * 255)) <= 2,
    "the crop starts where the box does",
  );

  const stitch = await sharp(files.compositeMask)
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.deepEqual([stitch.info.width, stitch.info.height], [512, 512]);
  const at = (x: number, y: number) => stitch.data[y * 512 + x];
  const paintLeft = 1000 - files.box.x;
  assert.equal(at(256, 256), 255, "the painted middle is fully replaced");
  assert.equal(at(paintLeft, 256), 255, "the painted edge is fully replaced");
  assert.equal(at(5, 5), 0, "the context band keeps the original");
  assert.ok(
    at(paintLeft - 15, 256) > 0 && at(paintLeft - 15, 256) < 255,
    "the seam fades outside the paint",
  );
  assert.equal(at(paintLeft - 21, 256), 0, "the seam stays inside the sampling mask");
  const hard = await inpaintFiles(sharp, source, mask, { targetPixels: 1024 * 1024, feather: 0 });
  assert.ok(hard);
  const hardStitch = await sharp(hard.compositeMask).extractChannel(0).raw().toBuffer();
  assert.equal(hardStitch[256 * 512 + paintLeft], 255, "without softness the paint is still whole");

  const sampling = await sharp(files.samplingMask)
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const scale = files.work.width / 512;
  const sampledAt = (x: number) =>
    sampling.data[Math.round(256 * scale) * files.work.width + Math.round(x * scale)];
  assert.equal(
    sampling.data[Math.round(256 * scale) * files.work.width + Math.round(256 * scale)],
    255,
  );
  assert.equal(
    sampledAt(paintLeft - 20),
    255,
    "grown a little past the painted edge, at full strength",
  );
  assert.equal(sampledAt(paintLeft - 21), 0);
  assert.ok(
    sampling.data.every((value) => value === 0 || value === 255),
    "hard: on or off, no half-way edge",
  );

  const empty = await sharp(Buffer.alloc(400 * 300), {
    raw: { width: 400, height: 300, channels: 1 },
  })
    .png()
    .toBuffer();
  assert.equal(
    await inpaintFiles(sharp, source, empty, { targetPixels: 1024 * 1024, feather: 0.4 }),
    null,
  );
});

test("Radiance's mask covers the first picture, transparent only where the mask was painted", async () => {
  const sharp = (await import("sharp")).default;
  const picture = await sharp({
    create: { width: 64, height: 32, channels: 3, background: "#808080" },
  })
    .png()
    .toBuffer();
  // Painted on the left half of a mask at half the picture's size.
  const painted = Buffer.alloc(32 * 16);
  for (let y = 0; y < 16; y += 1) painted.fill(255, y * 32, y * 32 + 16);
  const mask = await sharp(painted, { raw: { width: 32, height: 16, channels: 1 } })
    .png()
    .toBuffer();
  const output = await radianceMask(sharp, picture, mask);
  assert.ok(output);
  const { data, info } = await sharp(output)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [64, 32]);
  const alpha = (x: number, y: number) => data[(y * 64 + x) * info.channels + 3];
  assert.equal(alpha(4, 16), 0);
  assert.equal(alpha(60, 16), 255);
  assert.equal(
    await radianceMask(
      sharp,
      picture,
      await sharp(Buffer.alloc(32 * 16), { raw: { width: 32, height: 16, channels: 1 } })
        .png()
        .toBuffer(),
    ),
    null,
  );
});
