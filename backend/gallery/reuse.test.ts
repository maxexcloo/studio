import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import sharp from "sharp";

import { temporaryFolder } from "../fixtures/temporary.ts";

const outputDir = temporaryFolder("studio-output-");
process.env.STUDIO_MEDIA_DIR = outputDir;
process.env.STUDIO_DATA_DIR = temporaryFolder("studio-data-");
const {
  galleryRevisionValue,
  hideGalleryItems,
  pageGallery: page,
  removeGalleryItems,
  replaceGalleryJob,
} = await import("./store.ts");
const { setGallery } = await import("../fixtures/gallery.ts");
const { generationSettings, makePendingItems } = await import("./records.ts");

test("the saved seed keeps zero and marks an unset seed Random", () => {
  const baseline = generationSettings({ seed: 0 });
  assert.equal(baseline.seed, 0);
  assert.equal(generationSettings({ steps: 0 }).steps, undefined);
  assert.equal(generationSettings({ steps: 8 }).steps, 8);
  assert.deepEqual(baseline.loras, []);
  assert.equal(generationSettings({ seed: "" }).seed, "Random");
});

const pageGallery = page as (
  ...args: Parameters<typeof page>
) => Extract<ReturnType<typeof page>, { nextCursor: string }>;

const url = (filename: string) =>
  `/comfy/view?${new URLSearchParams({ filename, subfolder: "", type: "media" })}`;

test("completed videos use their encoded dimensions instead of requested aspect or resolution", async (context) => {
  const encoder = "ffmpeg";
  try {
    execFileSync(encoder, ["-version"], { stdio: "ignore" });
  } catch {
    context.skip("Video encoder unavailable");
    return;
  }
  const filename = "portrait-video.mp4";
  execFileSync(encoder, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:size=96x160:rate=24",
    "-t",
    "0.25",
    "-c:v",
    "libx264",
    "-threads",
    "1",
    path.join(outputDir, filename),
  ]);
  const body = {
    kind: "video",
    prompt: "A hot-air balloon",
    width: 1280,
    height: 720,
    model: "custom:grok-video-standard",
    modelName: "grok-imagine-video",
    duration: 6,
    resolution: "720p",
    steps: 20,
    cfg: 8,
    sampler: "euler",
    scheduler: "simple",
  };
  setGallery(makePendingItems("actual-video-size", body));
  const [completed] = await replaceGalleryJob(
    "actual-video-size",
    [{ url: url(filename), filename, type: "video" }],
    body,
    new Map(),
  );
  assert.equal(completed.width, 96);
  assert.equal(completed.height, 160);
  assert.equal(completed.settings.duration, 6);
  assert.equal(completed.settings.resolution, "720p");
  for (const field of ["steps", "cfg", "sampler", "scheduler"] as const)
    assert.equal(completed.settings[field], undefined);
  assert.equal(pageGallery({}).items[0].height, 160);
});

test("an Extend is saved joined onto the video it continued", async (context) => {
  const encoder = "ffmpeg";
  try {
    execFileSync(encoder, ["-version"], { stdio: "ignore" });
  } catch {
    context.skip("Video encoder unavailable");
    return;
  }
  const clip = (filename: string, colour: string) =>
    execFileSync(encoder, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=${colour}:size=96x160:rate=24:duration=1`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      path.join(outputDir, filename),
    ]);
  clip("source-clip.mp4", "red");
  clip("extension-clip.mp4", "blue");
  // The source finishes as a run of its own, as it would have before being extended.
  const sourceBody = { kind: "video", prompt: "A wave" };
  setGallery(makePendingItems("source-job", sourceBody));
  const [source] = await replaceGalleryJob(
    "source-job",
    [{ url: url("source-clip.mp4"), filename: "source-clip.mp4", type: "video" }],
    sourceBody,
    new Map(),
  );
  const body = {
    kind: "video",
    prompt: "The wave rolls on",
    referenceAssets: [{ assetId: `${source.id}:last-frame`, slot: "start" }],
  };
  setGallery([source, ...makePendingItems("extend-job", body)]);
  const [completed] = await replaceGalleryJob(
    "extend-job",
    [{ url: url("extension-clip.mp4"), filename: "extension-clip.mp4", type: "video" }],
    body,
    new Map(),
  );
  assert.equal(completed.outputName, "extension-clip-joined.mp4");
  assert.match(completed.url!, /extension-clip-joined\.mp4/);
  assert.ok(fs.existsSync(path.join(outputDir, "extension-clip-joined.mp4")));
  // The extension's own file stays for a retried save or a provider's recorded output.
  assert.ok(fs.existsSync(path.join(outputDir, "extension-clip.mp4")));
  const { probeVideo } = await import("./video-previews.ts");
  const joined = await probeVideo(path.join(outputDir, "extension-clip-joined.mp4"));
  assert.ok(joined);
  assert.ok(joined.durationMs > 1800, `got ${joined.durationMs} ms`);
  assert.equal(completed.playbackDurationMs, joined.durationMs);
  assert.equal(completed.durationMs, 0);
  // A retried save takes the joined clip already made.
  const [retried] = await replaceGalleryJob(
    "extend-job",
    [{ url: url("extension-clip.mp4"), filename: "extension-clip.mp4", type: "video" }],
    body,
    new Map(),
  );
  assert.equal(retried.url, completed.url);
  // Deleting the joined video deletes the extension's own clip with it, not the source.
  removeGalleryItems([retried]);
  assert.ok(!fs.existsSync(path.join(outputDir, "extension-clip-joined.mp4")));
  assert.ok(!fs.existsSync(path.join(outputDir, "extension-clip.mp4")));
  assert.ok(fs.existsSync(path.join(outputDir, "source-clip.mp4")));
});

test("an Extend that can't be joined onto its video fails instead of saving apart", async () => {
  // Neither clip reads as a video, so the join fails.
  for (const name of ["broken-source.mp4", "broken-extension.mp4"])
    fs.writeFileSync(path.join(outputDir, name), "not a video");
  const sourceBody = { kind: "video", prompt: "A wave" };
  setGallery(makePendingItems("broken-source-job", sourceBody));
  const [source] = await replaceGalleryJob(
    "broken-source-job",
    [{ url: url("broken-source.mp4"), filename: "broken-source.mp4", type: "video" }],
    sourceBody,
    new Map(),
  );
  const extension = {
    url: url("broken-extension.mp4"),
    filename: "broken-extension.mp4",
    type: "video",
  };
  const extend = (assetId: string) => {
    const body = {
      kind: "video",
      prompt: "The wave rolls on",
      referenceAssets: [{ assetId, slot: "start" }],
    };
    setGallery([source, ...makePendingItems("broken-extend-job", body)]);
    return replaceGalleryJob("broken-extend-job", [extension], body, new Map());
  };
  await assert.rejects(extend(`${source.id}:last-frame`), { extendFailed: true });
  await assert.rejects(extend("gone-video:last-frame"), {
    extendFailed: true,
    message: /no longer in the gallery/,
  });
  assert.ok(!fs.existsSync(path.join(outputDir, "broken-extension-joined.mp4")));
});

test("a video that cannot be probed still completes with its requested dimensions", async () => {
  const filename = "unreadable-video.mp4";
  fs.writeFileSync(path.join(outputDir, filename), "not a video");
  const body = {
    kind: "video",
    prompt: "A heron",
    width: 720,
    height: 1280,
    steps: 8,
    cfg: 1,
    sampler: "euler",
    scheduler: "simple",
  };
  setGallery(makePendingItems("fallback-video-size", body));
  const [completed] = await replaceGalleryJob(
    "fallback-video-size",
    [{ url: url(filename), filename, type: "video" }],
    body,
    new Map(),
  );
  assert.equal(completed.status, "done");
  assert.equal(completed.width, 720);
  assert.equal(completed.height, 1280);
  assert.equal(completed.settings.steps, 8);
});

test("a finished image records the size its file came out at, not the size asked for", async () => {
  const filename = "reference-framed.png";
  const square = { width: 40, height: 40, channels: 3 as const, background: "white" };
  fs.writeFileSync(
    path.join(outputDir, filename),
    await sharp({ create: square }).png().toBuffer(),
  );
  // A graph that draws at its reference's size ignores the 16:9 size the composer sent.
  const body = { kind: "image", prompt: "A mural", width: 1368, height: 768 };
  const [completed] = await replaceGalleryJob(
    "reference-framed",
    [{ url: url(filename), filename, type: "image" }],
    body,
    new Map(),
  );
  assert.equal(completed.width, 40);
  assert.equal(completed.height, 40);
});

test("a result keeps the prompt the queue wrote with its model and thinking, not the request", async () => {
  const filename = "written-prompt.png";
  fs.writeFileSync(path.join(outputDir, filename), "png");
  // A queue job's input, as the cloud adapter passes it on.
  const body = {
    kind: "image",
    prompt: "The bird takes flight",
    writing: {
      kind: "animate" as const,
      title: undefined,
      theme: "action",
      source: "An amber bird",
      prompt: "The bird takes flight",
      model: "local/text",
      thinking: "A take-off reads best.",
    },
  };
  const [completed] = await replaceGalleryJob(
    "written-prompt",
    [{ url: url(filename), filename, type: "image" }],
    body,
    new Map(),
  );
  assert.equal(completed.prompt, "The bird takes flight");
  assert.deepEqual(completed.writing, {
    kind: "animate",
    model: "local/text",
    thinking: "A take-off reads best.",
  });
});

test("separate variants keep their requested composer count without retrying the whole group", async () => {
  const body = {
    kind: "image",
    prompt: "a heron",
    count: 1,
    variationCount: 4,
    profileId: "custom:reference",
    createdAt: new Date().toISOString(),
  };
  const pending = makePendingItems("separate-variant", body);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].settings.count, 1);
  assert.equal(pending[0].settings.variationCount, 4);
  setGallery(pending);
  const completed = await replaceGalleryJob(
    "separate-variant",
    [{ url: url("variant.png"), filename: "variant.png", type: "image" }],
    body,
    new Map(),
  );
  assert.equal(completed.length, 1);
  assert.equal(completed[0].settings.count, 1);
  assert.equal(completed[0].settings.variationCount, 4);
});

test("a run that reuses a deleted image's file name still shows when it finishes", async () => {
  // The newest image, studio_00042_.png, exists; a run starts; then that image is deleted.
  fs.writeFileSync(path.join(outputDir, "studio_00042_.png"), "old");
  const old = {
    id: url("studio_00042_.png"),
    url: url("studio_00042_.png"),
    status: "done",
    type: "image",
    createdAt: new Date(Date.now() - 60_000).toISOString(),
  };
  const body = {
    kind: "image",
    prompt: "a fox",
    count: 1,
    createdAt: new Date(Date.now() - 5_000).toISOString(),
  };
  const pending = makePendingItems("job-1", body);
  setGallery([...pending, old]);
  fs.unlinkSync(path.join(outputDir, "studio_00042_.png"));
  hideGalleryItems([old]);
  setGallery(pending);
  const since = galleryRevisionValue();

  // ComfyUI saves the run under the freed name.
  fs.writeFileSync(path.join(outputDir, "studio_00042_.png"), "new");
  await replaceGalleryJob(
    "job-1",
    [{ url: url("studio_00042_.png"), filename: "studio_00042_.png", type: "image" }],
    body,
    new Map(),
  );

  assert.ok(galleryRevisionValue() > since);
  assert.deepEqual(
    pageGallery({}).items.map((item) => item.url),
    [url("studio_00042_.png")],
  );
});

test("a finished image is listed at once, before the folder listing catches up", async () => {
  const finished = () => pageGallery({}).items.filter((item) => item.status === "done").length;
  fs.writeFileSync(path.join(outputDir, "older.png"), "x");
  setGallery([
    {
      id: url("older.png"),
      url: url("older.png"),
      status: "done",
      type: "image",
      createdAt: new Date(Date.now() - 100_000).toISOString(),
    },
  ]);
  // Let the cached listing settle, then read it, as a page load does.
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const body = { kind: "image", prompt: "a heron", count: 1, createdAt: new Date().toISOString() };
  setGallery([...makePendingItems("job-2", body), ...pageGallery({}).items]);
  assert.equal(finished(), 1);
  fs.writeFileSync(path.join(outputDir, "fresh.png"), "y");
  await replaceGalleryJob(
    "job-2",
    [{ url: url("fresh.png"), filename: "fresh.png", type: "image" }],
    body,
    new Map(),
  );
  assert.equal(finished(), 2);
  assert.ok(pageGallery({}).items.some((item) => item.url === url("fresh.png")));
});

test("an image shown upscaled is used upscaled, at the original's size", async () => {
  const { bytesForReferenceAccount } = await import("../reference/references.ts");
  const png = (width: number, height: number, r: number) =>
    sharp({ create: { width, height, channels: 3, background: { r, g: 0, b: 0 } } })
      .png()
      .toBuffer();
  fs.writeFileSync(path.join(outputDir, "ref.png"), await png(64, 48, 10));
  fs.writeFileSync(path.join(outputDir, "ref-up.png"), await png(256, 192, 250));
  const item = {
    id: url("ref.png"),
    url: url("ref.png"),
    outputName: "ref.png",
    status: "done",
    type: "image",
    createdAt: new Date().toISOString(),
    upscaleActive: true,
    upscale: { status: "done", url: url("ref-up.png"), outputName: "ref-up.png" },
  };
  setGallery([item]);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const id = `gallery:${Buffer.from(item.url).toString("base64url")}`;
  const used = await bytesForReferenceAccount(undefined, id);
  const meta = await sharp(used.buffer).metadata();
  const { data } = await sharp(used.buffer).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([meta.width, meta.height, data[0] > 200], [64, 48, true]);

  setGallery([{ ...item, upscaleActive: false }]);
  const original = await bytesForReferenceAccount(undefined, id);
  const { data: originalData } = await sharp(original.buffer)
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.ok(originalData[0] < 50);
});

test("Radiance reference settings omit unsupported denoise", async () => {
  const { useWorkloadWorkers } = await import("../runtime/workers.ts");
  useWorkloadWorkers([
    {
      id: "radiance",
      label: "Radiance",
      url: "http://radiance:8000",
      kind: "image",
      backend: "radiance",
      gpus: 2,
      namespace: "fixture",
    },
    {
      id: "comfyui",
      label: "ComfyUI",
      url: "http://comfyui:8188",
      kind: "image",
      namespace: "fixture",
      gpus: 1,
    },
  ]);
  const reference = {
    kind: "image",
    comfyBackend: "radiance",
    referenceAssets: [{ assetId: "reference" }],
    denoise: 0.7,
  };
  assert.equal(generationSettings(reference).denoise, undefined);
  assert.equal(generationSettings({ ...reference, comfyBackend: "comfyui" }).denoise, 0.7);
  useWorkloadWorkers([]);
});
