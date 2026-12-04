import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const outputDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "studio-output-")));
const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "studio-data-")));
process.env.STUDIO_DATA_DIR = dataDir;
process.env.STUDIO_MEDIA_DIR = outputDir;
const { importedImageFile } = await import("./files.ts");
const store = await import("./store.ts");
const { setGallery } = await import("../fixtures/gallery.ts");
const { mediaPath, mediaUrls } = await import("../persistence/media-paths.ts");
const { fillVideoMetadata } = await import("./video-metadata.ts");
test.after(() => {
  for (const folder of [outputDir, dataDir]) fs.rmSync(folder, { recursive: true, force: true });
});

const pageGallery = store.pageGallery as (
  ...args: Parameters<typeof store.pageGallery>
) => Extract<ReturnType<typeof store.pageGallery>, { nextCursor: string }>;

test("search looks through prompts, set titles, models and LoRAs; ratings filter in SQL", () => {
  const done = (id: string, extra: Record<string, unknown>) => ({
    id,
    url: id,
    status: "done",
    type: "image",
    createdAt: new Date().toISOString(),
    ...extra,
  });
  setGallery([
    done("s1", { prompt: "a red fox in snow", model: "flux1-dev.safetensors" }),
    done("s2", {
      prompt: "a blue owl",
      model: "sdxl_base.safetensors",
      settings: { loras: [{ name: "Film Grain.safetensors" }] },
      resultSet: {
        id: "set-a",
        title: "Variety Test",
        index: 0,
        variation: "Owl Librarian",
        character: { id: "chr-mara", name: "Mara" },
      },
    }),
    {
      id: "s3",
      url: "",
      status: "pending",
      type: "image",
      prompt: "running now",
      createdAt: new Date().toISOString(),
    },
  ]);
  const ids = (filter: ReturnType<typeof store.galleryFilter>) =>
    pageGallery({ filter })
      .items.map((item) => item.id)
      .sort();
  assert.deepEqual(
    ids(store.galleryFilter({ q: "FOX snow" })),
    ["s1", "s3"],
    "every word, any case; a running job stays",
  );
  assert.deepEqual(ids(store.galleryFilter({ q: "sdxl" })), ["s2", "s3"]);
  assert.deepEqual(ids(store.galleryFilter({ q: "grain" })), ["s2", "s3"]);
  // An MCP result set's title and the result's own title there find it too.
  assert.deepEqual(ids(store.galleryFilter({ q: "variety librarian" })), ["s2", "s3"]);
  assert.deepEqual(ids(store.galleryFilter({ q: "mara" })), ["s2", "s3"]);
  assert.equal(store.galleryFilter({ q: "  " }), null);
  assert.deepEqual(ids(store.galleryFilter({ model: "sdxl", lora: "grain" })), ["s2", "s3"]);
  assert.deepEqual(ids(store.galleryFilter({ q: "owl", model: "flux" })), ["s3"]);
  const page = pageGallery({ filter: store.galleryFilter({ model: "sdxl" }), limit: 1 });
  const next = pageGallery({
    filter: store.galleryFilter({ model: "sdxl" }),
    limit: 1,
    cursor: page.nextCursor,
  });
  assert.deepEqual([...page.items, ...next.items].map((item) => item.id).sort(), ["s2", "s3"]);

  const rated = (rating: string) =>
    pageGallery({ query: { rating } })
      .items.map((item) => item.id)
      .sort();
  store.setGalleryRatings(["s2"], "liked");
  store.setGalleryRatings(["s1"], "disliked");
  assert.deepEqual(rated("liked"), ["s2"]);
  assert.deepEqual(rated("disliked"), ["s1"]);
  assert.deepEqual(ids(null), ["s2", "s3"], "a disliked image leaves the gallery");
  store.setGalleryRatings(["s1", "s2"], null);
  assert.deepEqual([rated("liked"), ids(null)], [[], ["s1", "s2", "s3"]]);
});

test(
  "older videos get their saved playback length even when their dimensions are already recorded",
  { skip: spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0 },
  async () => {
    const recorded = (filename: string, fields: Record<string, unknown> = {}) => ({
      id: filename,
      ...mediaUrls(filename, "studio"),
      status: "done",
      type: "video",
      createdAt: new Date().toISOString(),
      settings: { frames: 12, fps: 24 },
      ...fields,
    });
    const joined = recorded("legacy-joined.mp4", { width: 32, height: 18, rating: "liked" });
    const missingSize = recorded("legacy-size.mp4", { playbackDurationMs: 1000 });
    const complete = recorded("complete.mp4", { width: 32, height: 18, playbackDurationMs: 1000 });
    const imported = recorded("imported.mp4", {
      id: "civitai:42",
      url: "/api/presets/42/media",
      width: 32,
      height: 18,
    });
    const fixture = new URL("../../tests/browser/media/dream-preview.mp4", import.meta.url);
    for (const file of [
      mediaPath(joined.id, "studio"),
      mediaPath(missingSize.id, "studio"),
      importedImageFile(imported),
    ]) {
      assert.ok(file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(fixture, file);
    }
    setGallery([joined, missingSize, complete, imported]);
    assert.equal(await fillVideoMetadata(), 3);
    const savedJoin = store.galleryItem(joined.id)!;
    assert.equal(savedJoin.playbackDurationMs, 1000);
    assert.equal(savedJoin.rating, "liked");
    assert.deepEqual(savedJoin.settings, { frames: 12, fps: 24 });
    const savedSize = store.galleryItem(missingSize.id)!;
    assert.deepEqual(
      [savedSize.width, savedSize.height, savedSize.playbackDurationMs],
      [32, 18, 1000],
    );
    assert.equal(store.galleryItem(complete.id)!.playbackDurationMs, 1000);
    assert.equal(store.galleryItem(imported.id)!.playbackDurationMs, 1000);
    assert.equal(await fillVideoMetadata(), 0);
  },
);
