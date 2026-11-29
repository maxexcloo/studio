import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import type { EnrichItem, Enriched } from "./enrich.ts";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "studio-enrich-"));
process.env.STUDIO_DATA_DIR = data;
process.env.STUDIO_ENV_FILE = "/dev/null";
process.env.STUDIO_GALLERY_CAPTIONS = "1";
process.env.STUDIO_MULTI_USER = "0";
const { captionVersion } = await import("./captions.ts");
const { createEnricher } = await import("./enrich.ts");
const { putGalleryItems } = await import("../gallery/store.js");
const { closeRuntimeDatabase } = await import("../persistence/runtime.ts");
after(() => {
  closeRuntimeDatabase(data);
  fs.rmSync(data, { recursive: true, force: true });
});

const scene = {
  name: "Red Timber Barn",
  description: "A red slatted barn with a fieldstone foundation.",
  evidence: "Red wood slats over rough stone",
};

/** A task's idle work that wants the items `wants` names, recording what it still holds. */
const task = (wants: (item: EnrichItem) => boolean, held: Set<string>) => ({
  async take(items: EnrichItem[]) {
    const taken = items.filter(wants);
    for (const item of taken) held.add(String(item.id));
    return {
      items: taken,
      release: () => taken.forEach((item) => held.delete(String(item.id))),
    };
  },
});

/** The next steps work, whose task keeps whatever the reply gave. */
const steps = (wants: () => boolean, held: Set<string>) => ({
  ...task(wants, held),
  task: () => ({
    instructions: "Suggest changes.",
    context: "A red barn.",
    shape: "{}",
    keep: (reply: unknown) =>
      reply ? { nextSteps: { steps: [{ label: "Snow", request: "add snow" }], at: "" } } : {},
  }),
});

function enricher({
  caption = true,
  title = true,
  brief = "",
  describe = false,
  next = false,
  titled = "",
  fail = false,
}) {
  const asked: Record<string, unknown>[] = [];
  const saved: [string, Enriched][] = [];
  const held = new Set<string>();
  const work = createEnricher<EnrichItem>({
    writer: {
      enrich: async (request) => {
        asked.push(request);
        if (fail) throw new Error("model unavailable");
        return {
          model: "vision",
          ...(request.caption ? { caption: { text: "A barn.", tags: ["barn"] } } : {}),
          ...(request.cards ? { cards: { scene } } : {}),
          ...(request.title ? { title: "Red Barn" } : {}),
          ...(request.brief ? { review: { score: 3, miss: "no sea" } } : {}),
          ...(request.steps ? { steps: [{ label: "Snow", request: "add snow" }] } : {}),
        };
      },
    },
    captions: task(() => caption, held),
    titles: task(() => title, held),
    reviews: { ...task(() => Boolean(brief), held), brief: () => brief },
    prompts: task(() => describe, held),
    steps: steps(() => next, held),
    titled: () => titled || undefined,
    explicit: () => false,
    text: () => ({ side: "cloud", uncensored: false }),
    image: async () => ({ mime: "image/jpeg", data: "" }),
    save: (item, enriched) => saved.push([String(item.id), enriched]),
    failed: () => {},
    now: () => 0,
  });
  return { work, asked, saved, held };
}
const item: EnrichItem = { id: "barn", type: "image", status: "done", prompt: "A red barn" };

test("a finished image is read once for its caption, title, review and next steps, each saved as the gallery keeps it", async () => {
  const { work, asked, saved, held } = enricher({ brief: "Subjects: the sea", next: true });
  const done = await work.completed([item]);
  assert.equal(asked.length, 1);
  assert.deepEqual(
    [asked[0].caption, asked[0].title, asked[0].brief, asked[0].describe, asked[0].steps],
    [
      true,
      true,
      "Subjects: the sea",
      false,
      { instructions: "Suggest changes.", context: "A red barn.", shape: "{}" },
    ],
  );
  const caption = {
    text: "A barn.",
    tags: ["barn"],
    model: "vision",
    at: new Date(0).toISOString(),
    version: captionVersion(),
  };
  assert.equal(saved.length, 1);
  const [[id, { review, ...rest }]] = saved;
  assert.equal(id, "barn");
  assert.deepEqual(rest, {
    caption,
    title: "Red Barn",
    nextSteps: { steps: [{ label: "Snow", request: "add snow" }], at: "" },
  });
  assert.deepEqual(
    [review?.score, review?.miss, review?.model, review?.at],
    [3, "no sea", "vision", caption.at],
  );
  assert.match(String(review?.brief), /^[0-9a-f]{12}$/);
  assert.equal(done.get(item)?.title, "Red Barn");
  assert.equal(held.size, 0, "every task's claim is released");
});

test("a title alone needs no read, and a sibling's title is taken without asking", async () => {
  const alone = enricher({ caption: false });
  assert.deepEqual((await alone.work.completed([item])).get(item), {});
  assert.equal(alone.asked.length, 0);
  assert.deepEqual(alone.saved, []);

  const sibling = enricher({ titled: "Old Barn" });
  await sibling.work.completed([item]);
  assert.equal(sibling.asked[0].title, false);
  assert.equal(sibling.saved[0][1].title, "Old Barn");
});

test("only the first caption of a recent ordinary owned generation can save inferred cards", async () => {
  const fresh = {
    ...item,
    id: "new-barn",
    url: "/media/new-barn.png",
    jobId: "job",
    createdAt: new Date(0).toISOString(),
  };
  putGalleryItems([fresh]);
  const { work, asked } = enricher({});
  assert.deepEqual((await work.completed([fresh])).get(fresh)?.cardSuggestions, { scene });
  assert.equal(asked.length, 1);
  for (const skipped of [
    { ...fresh, caption: { text: "Already read" } },
    { ...fresh, index: 1 },
    { ...fresh, uploaded: true },
    { ...fresh, writing: { kind: "sheet" } },
    { ...fresh, createdAt: new Date(-25 * 60 * 60_000).toISOString() },
    { ...fresh, resultSet: { context: { scene: { name: "Declared Mill" } } } },
    { ...fresh, dream: { state: "kept" } },
    { ...fresh, ownerId: "another-account" },
  ]) {
    assert.equal((await work.completed([skipped])).get(skipped)?.cardSuggestions, undefined);
    assert.equal(asked.at(-1)?.cards, false);
  }

  putGalleryItems([{ ...fresh, jobId: "replacement-job" }]);
  assert.equal((await work.completed([fresh])).get(fresh)?.cardSuggestions, undefined);
  putGalleryItems([{ ...fresh, ownerId: "another-account" }]);
  assert.equal((await work.completed([fresh])).get(fresh)?.cardSuggestions, undefined);
  const failed = enricher({ fail: true });
  assert.deepEqual((await failed.work.completed([fresh])).get(fresh), {});
  assert.deepEqual(failed.saved, []);
  assert.equal(failed.held.size, 0);
});

test("the caption work's read fails without a caption, leaving the item to retry", async () => {
  const { work } = enricher({});
  await work.caption(item, new AbortController().signal);
  const failing = createEnricher<EnrichItem>({
    writer: { enrich: async () => ({ model: "vision", title: "Red Barn" }) },
    captions: task(() => true, new Set()),
    titles: task(() => true, new Set()),
    reviews: { ...task(() => false, new Set()), brief: () => "" },
    prompts: task(() => false, new Set()),
    steps: steps(() => false, new Set()),
    titled: () => undefined,
    explicit: () => false,
    text: () => ({ side: "cloud", uncensored: false }),
    image: async () => ({ mime: "image/jpeg", data: "" }),
    save: () => {},
    failed: () => {},
  });
  await assert.rejects(failing.caption(item, new AbortController().signal), /unusable reply/);
});
