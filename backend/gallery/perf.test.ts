import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";
import type { GalleryRecord } from "./store.ts";

const outputDir = temporaryFolder("studio-output-");
process.env.STUDIO_MEDIA_DIR = outputDir;
const dataDir = temporaryFolder("studio-data-");
process.env.STUDIO_DATA_DIR = dataDir;
const { galleryKey } = await import("../persistence/gallery-rows.ts");
const { Store } = await import("../domain/store.ts");
const { runtimeDatabase } = await import("../persistence/runtime.ts");
const {
  eachGalleryItem,
  filterVisibleGallery,
  forgetGalleryItems,
  galleryItems,
  galleryProfileOutputs,
  galleryRevisionValue,
  hideGalleryItems,
  pageGallery: page,
  pageGalleryAsync,
  updateGalleryJob,
  visibleForResultMetadata,
  visibleGenerationItems,
} = await import("./store.ts");
const { readGalleryRows } = await import("../fixtures/gallery-rows.ts");
const { setGallery, gallery: galleryRows } = await import("../fixtures/gallery.ts");

const pageGallery = page as (
  ...args: Parameters<typeof page>
) => Extract<ReturnType<typeof page>, { nextCursor: string }>;

const output = (name: string, subfolder = "") => ({
  id: name,
  status: "done",
  type: "image" as const,
  createdAt: new Date().toISOString(),
  url: `/comfy/view?${new URLSearchParams({ filename: name, subfolder, type: "media" })}`,
});

test("an output deleted outside the app drops out of the gallery", async () => {
  fs.mkdirSync(path.join(outputDir, "run"), { recursive: true });
  fs.writeFileSync(path.join(outputDir, "run", "keep.png"), "png");
  fs.writeFileSync(path.join(outputDir, "run", "gone.png"), "png");
  const items = [output("keep.png", "run"), output("gone.png", "run")];
  setGallery(items);
  assert.deepEqual(
    filterVisibleGallery(items).map((item) => item.id),
    ["keep.png", "gone.png"],
  );
  fs.unlinkSync(path.join(outputDir, "run", "gone.png"));
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.deepEqual(
    filterVisibleGallery(items).map((item) => item.id),
    ["keep.png"],
  );
  assert.deepEqual(
    pageGallery({ sort: "oldest" }).items.map((item) => item.id),
    ["keep.png"],
  );
});

test("result metadata can be prepared before a saved Dream result reaches the gallery", () => {
  const dream = { state: "unseen", prompt: "", why: "", at: "" } as const;
  const unseen = { ...output("dream-metadata.png"), dream };
  fs.writeFileSync(path.join(outputDir, unseen.id), "png");

  assert.deepEqual(filterVisibleGallery([unseen]), []);
  assert.equal(visibleForResultMetadata(unseen), true);
  assert.equal(visibleForResultMetadata({ ...unseen, dream: { ...dream, state: "kept" } }), true);
  assert.equal(
    visibleForResultMetadata({ ...unseen, dream: { ...dream, state: "discarded" } }),
    false,
  );
  assert.equal(visibleForResultMetadata({ ...unseen, url: "" }), false);
  assert.equal(
    visibleForResultMetadata({ ...output("missing-metadata.png"), dream: unseen.dream }),
    false,
  );
});

// Not Comfy outputs (no /comfy/view URL), so no file checks: this measures the list work alone.
const bigGallery = (count: number): (Omit<GalleryRecord, "url"> & { jobId: string })[] => {
  const start = Date.parse("2026-01-01T00:00:00Z");
  return Array.from({ length: count }, (_, index) => ({
    id: `local-${index}`,
    jobId: `job-${Math.floor(index / 4)}`,
    index: index % 4,
    status: index % 97 === 0 ? "failed" : "done",
    type: index % 11 === 0 ? "video" : "image",
    prompt: `a quiet harbour at dawn, number ${index}`,
    // Four images per job share a time, like a batch.
    createdAt: new Date(start + Math.floor(index / 4) * 1000).toISOString(),
    settings: { steps: 20, cfg: 4, sampler: "euler", scheduler: "simple", seed: index },
  }));
};

test("paging through 50,000 items serves each once, newest first, with exact counts", () => {
  const items = bigGallery(50_000);
  setGallery(items);
  const seen = [];
  let cursor = "";
  let pages = 0;
  do {
    const page = pageGallery({ limit: 220, cursor });
    assert.equal(page.totalApprox, 50_000);
    seen.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor && pages < 1000);
  assert.equal(new Set(seen).size, seen.length, "no item is served twice");
  assert.equal(seen.length, 50_000);
  assert.deepEqual(
    seen.slice(0, 4),
    ["local-49996", "local-49997", "local-49998", "local-49999"],
    "newest first, a batch in its own order",
  );

  const videos = pageGallery({ type: "video", limit: 500, includeFailed: false });
  assert.ok(videos.items.every((item) => item.type === "video" && item.status !== "failed"));
  assert.equal(
    videos.totalApprox,
    items.filter((item) => item.type === "video" && item.status !== "failed").length,
  );
});

test("the timeline yields and retries a list invalidated while it builds", async () => {
  const items = bigGallery(600).map((item) => ({ ...item, status: "done" }));
  setGallery(items);
  const options = {
    dates: new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", dateStyle: "short" }),
    filterKey: "timeline",
    includeFailed: false,
  };
  let changed = false;
  setImmediate(() => {
    updateGalleryJob(items[0].jobId, { status: "failed" });
    changed = true;
  });
  const result = await pageGalleryAsync(options);
  assert.ok("days" in result);
  assert.equal(changed, true);
  assert.equal(
    result.days.reduce((sum, day) => sum + day.count, 0),
    items.length - 4,
  );
  const next = await pageGalleryAsync(options);
  assert.ok("days" in next);
  assert.strictEqual(next.days, result.days);
});

test("a walk over every item costs about one read of the gallery, not a sort per batch", () => {
  const items = bigGallery(5000).map((item, index) => ({
    ...item,
    ...(index % 3 === 1 && { uploaded: true }),
    ...(index % 5 === 2 && { dream: { state: "unseen" } }),
  }));
  setGallery(items);
  const timed = (read: () => GalleryRecord[]) => {
    const started = performance.now();
    const items = read();
    return { ms: performance.now() - started, items };
  };
  const whole = timed(() => galleryItems());
  const walk = timed(() => [...eachGalleryItem()]);
  assert.equal(new Set(walk.items.map((item) => item.id)).size, 5000, "every item once");
  // Sorting the gallery for each of the 25 batches takes about 25 times as long.
  assert.ok(walk.ms < whole.ms * 5, `${walk.ms} ms walking, ${whole.ms} ms reading all`);
});

test("paging through a search serves every match once, testing each item once", () => {
  setGallery(bigGallery(5000));
  let tested = 0;
  const filter = (item: GalleryRecord) => {
    tested += 1;
    return item.type === "video";
  };
  const seen = [];
  let cursor = "";
  let pages = 0;
  do {
    const page = pageGallery({ limit: 100, cursor, filter, filterKey: "videos" });
    seen.push(...page.items.map((item) => item.id));
    assert.equal(page.totalApprox, 455);
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor);
  assert.equal(new Set(seen).size, 455);
  assert.equal(tested, 5000, `each item is tested once across ${pages} pages`);
});

test("failed selection reuses search and rank membership and reads beyond the first page", () => {
  const items = bigGallery(5000);
  setGallery(items);
  let tested = 0;
  const listing = {
    filter: () => ++tested > 0,
    filterKey: "ranked search",
    rank: (item: GalleryRecord) => item.settings!.seed as number,
    limit: 60,
  };
  const page = pageGallery(listing);
  assert.ok(page.hasMore);
  const failed = pageGallery({ ...listing, selection: "failed" });
  assert.deepEqual(
    failed.items.map(({ id }) => id),
    items
      .filter(({ status }) => status === "failed")
      .reverse()
      .map(({ id }) => id),
  );
  assert.equal(tested, items.length, "quick selection reuses the listing's membership");
});

test("sparse failed selection follows the gallery's chronological order", () => {
  const items = bigGallery(500);
  items[0].resultSet = { id: "set-a", index: 0, title: "Set A" };
  items[496].resultSet = { id: "set-a", index: 0, title: "Set A" };
  setGallery(items);
  const listing = pageGallery({ selection: "all" });
  assert.equal(listing.items.at(-4)!.id, items[0].id);
  assert.deepEqual(
    pageGallery({ selection: "failed" }).items.map(({ id }) => id),
    listing.items.filter(({ status }) => status === "failed").map(({ id }) => id),
  );
});

test("a change to the gallery shows on the next page request", () => {
  setGallery(bigGallery(1000));
  assert.equal(pageGallery({ limit: 5 }).totalApprox, 1000);
  updateGalleryJob("job-249", { status: "cancelled" });
  assert.equal(pageGallery({ limit: 5 }).totalApprox, 996, "cancelled items leave the list");
  // A cursor whose item is gone continues after its time instead of starting over.
  const first = pageGallery({ limit: 3 });
  setGallery(galleryRows().filter((item) => item.id !== first.items.at(-1)!.id));
  const next = pageGallery({ limit: 3, cursor: first.nextCursor });
  assert.equal(
    next.items.some((item) => first.items.some((earlier) => earlier.id === item.id)),
    false,
  );
});

test("a large gallery keeps every row, and a change writes only its own row", () => {
  setGallery(bigGallery(50_001));
  const db = runtimeDatabase(dataDir);
  assert.equal(readGalleryRows(db).length, 50_001, "no record is dropped past 50,000");
  const changes = () => Number(db.prepare("SELECT total_changes() AS count").get()!.count);
  const before = changes();
  updateGalleryJob(galleryRows()[0].id, { prompt: "changed" });
  assert.equal(changes() - before, 1, "only the changed item's row is written");
});

test("a live preview reaches other browsers while rendering, and is never saved", () => {
  setGallery([
    {
      id: "job-1:0",
      jobId: "job-1",
      status: "pending",
      type: "image" as const,
      createdAt: new Date().toISOString(),
    },
  ]);
  const since = galleryRevisionValue();
  updateGalleryJob("job-1", { preview: "data:image/jpeg;base64,AAAA" }, { persist: false });
  assert.ok(galleryRevisionValue() > since);
  assert.equal(pageGallery({}).items[0].preview, "data:image/jpeg;base64,AAAA");
  const before = galleryRevisionValue();
  updateGalleryJob("job-1", { preview: "data:image/jpeg;base64,AAAA" }, { persist: false });
  assert.equal(galleryRevisionValue(), before, "an unchanged patch does not bump the revision");
  updateGalleryJob("job-1", { progress: { value: 2, max: 4 } });
  assert.equal(pageGallery({}).items[0].preview, "data:image/jpeg;base64,AAAA", "kept over a save");
  assert.equal(
    (readGalleryRows(runtimeDatabase(dataDir))[0] as { preview?: string }).preview,
    undefined,
  );
  updateGalleryJob("job-1", { status: "done" });
  assert.deepEqual(
    pageGallery({}).items.map((item) => [item.status, item.preview]),
    [["done", undefined]],
  );
});

test("progress shown but not saved goes when the item is saved again or deleted", () => {
  const tile = (id: string) => ({
    id,
    jobId: id,
    status: "pending",
    type: "image" as const,
    createdAt: new Date().toISOString(),
  });
  setGallery([tile("saved"), tile("deleted")]);
  for (const id of ["saved", "deleted"])
    updateGalleryJob(id, { progress: { value: 1, max: 4 } }, { persist: false });
  const progress = () =>
    Object.fromEntries(
      galleryRows().map((item) => [
        item.id,
        (item as GalleryRecord & { progress?: { value?: number } }).progress?.value,
      ]),
    );
  assert.deepEqual(progress(), { saved: 1, deleted: 1 });
  updateGalleryJob("saved", { status: "done", progress: null });
  forgetGalleryItems(galleryRows().filter((item) => item.id === "deleted"));
  assert.deepEqual(progress(), { saved: undefined });
  setGallery([tile("deleted")]);
  assert.equal(
    (galleryRows()[0] as GalleryRecord & { progress?: unknown }).progress,
    undefined,
    "a record put back starts without it",
  );
});

test("a search's list is kept across pages and enrichment, and rebuilt when items move", () => {
  setGallery(bigGallery(2000));
  let tested = 0;
  const filter = (item: GalleryRecord) => {
    tested += 1;
    return item.type === "video";
  };
  const page = (cursor = "") => pageGallery({ limit: 50, cursor, filter, filterKey: "videos" });
  const first = page();
  page(first.nextCursor);
  assert.equal(tested, 2000, "one walk serves every page");
  updateGalleryJob(first.items[0].id, { caption: { text: "a new caption", tags: [] } });
  page(first.nextCursor);
  assert.equal(tested, 2000, "a caption alone doesn't rebuild the list");
  updateGalleryJob(first.items[0].id, { status: "failed" });
  assert.equal(page().totalApprox, first.totalApprox, "failed items still list");
  assert.equal(tested, 4000, "a status change rebuilds it");
});

test("profile feedback reads recent finished outputs including dislikes, less deleted ones", () => {
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const run = (id: string, fields?: Record<string, unknown>) => ({
    id,
    jobId: id,
    type: "image" as const,
    status: "done",
    createdAt: at(1),
    settings: { profileId: `profile-${id}` },
    timing: { runMs: 1000 },
    ...fields,
  });
  setGallery([
    run("a"),
    run("b", { rating: "disliked", createdAt: at(2) }),
    run("c", { rating: "liked", createdAt: at(3) }),
    run("failed", { status: "failed" }),
    run("pending", { status: "pending" }),
    run("old", { createdAt: at(40) }),
    run("dream", { dream: { state: "unseen" } }),
  ]);
  hideGalleryItems([{ id: "a" }]);
  assert.deepEqual(
    galleryProfileOutputs(Date.now() - 30 * 86_400_000).map((item) => [
      item.profileId,
      item.rating,
    ]),
    [
      ["profile-c", "liked"],
      ["profile-b", "disliked"],
    ],
  );
});

test("a walk goes newest first and resumes after any record, across the gallery, Dream's pool and uploads", () => {
  const item = (id: string, minute: number, fields?: Record<string, unknown>) => ({
    ...output(id),
    url: undefined,
    createdAt: `2026-01-01T00:0${minute}:00.000Z`,
    ...fields,
  });
  setGallery([
    item("one", 1),
    item("two", 3),
    item("pooled", 2, { dream: { state: "unseen" } }),
    item("upload", 4, { uploaded: true }),
  ]);
  const walk = [...eachGalleryItem()].map((item) => item.id);
  assert.deepEqual(walk, ["upload", "two", "pooled", "one"]);
  for (const [index, id] of walk.entries())
    assert.deepEqual(
      [...eachGalleryItem({}, galleryKey({ id }))].map((item) => item.id),
      walk.slice(index + 1),
    );
  assert.deepEqual(
    [...eachGalleryItem({}, "gone")].map((item) => item.id),
    walk,
  );
});

test("Dream draws ready, prompted seeds from the owner's generation records with present media", async () => {
  const store = new Store(runtimeDatabase(dataDir));
  const alice = store.createSession("alice").id;
  const bob = store.createSession("bob").id;
  const job = (owner: string, session: string, profileId = "ready", prompt = "harbour") =>
    store.enqueue(owner, session, { profileId, prompt }, "image").id;

  fs.writeFileSync(path.join(outputDir, "dream-seed.png"), "png");
  const base = { ...output("dream-seed.png"), ownerId: "alice", rating: "liked" };
  const existing = (id: string, jobId: string) => ({ ...base, id, url: undefined, jobId });
  setGallery([
    { ...base, jobId: job("alice", alice) },
    existing("wrong-profile", job("alice", alice, "unavailable")),
    existing("blank-prompt", job("alice", alice, "ready", " ")),
    existing("wrong-owner", job("bob", bob)),
    existing("import", "not-a-job"),
    { ...base, ...output("missing.png"), jobId: job("alice", alice) },
  ]);
  const candidates = await visibleGenerationItems({
    ownerId: "alice",
    ownGeneration: true,
    promptedProfiles: ["ready"],
    rating: "liked",
    unlisted: false,
    sample: 6,
  });
  assert.deepEqual(
    candidates.map((item) => item.id),
    ["dream-seed.png"],
  );
});

test("the Next Steps walk skips prepared items and resumes after a prepared cursor", () => {
  const menu = { steps: [{ request: "A distinct change" }] };
  const items = bigGallery(12).map((item, i) => ({
    ...item,
    type: "image" as const,
    ...(i % 2 === 1
      ? { nextSteps: menu, editSteps: menu, recreateSteps: menu, motionIdeas: menu }
      : { nextSteps: menu }),
  }));
  setGallery(items);
  const query = { withoutResultMenus: true, unlistedFirst: true };
  const pending = [...eachGalleryItem(query)];
  assert.deepEqual(
    pending.map((item) => item.id).sort(),
    items
      .filter((_, i) => i % 2 === 0)
      .map((item) => item.id)
      .sort(),
  );
  const middle = [...eachGalleryItem()].find((item) => item.id === items[5].id);
  assert.deepEqual(
    [...eachGalleryItem(query, galleryKey(middle))].map((item) => item.id),
    [...eachGalleryItem({}, galleryKey(middle))]
      .filter((item) => !("motionIdeas" in item))
      .map((item) => item.id),
  );
});
