import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import type { MediaItem } from "../../shared/media.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-gallery-job-"));
process.env.STUDIO_DATA_DIR = dir;
process.env.STUDIO_MEDIA_DIR = dir;
const { setGallery } = await import("../fixtures/gallery.ts");
const { registerGalleryHistoryRoutes, registerGalleryReadRoutes } = await import("./routes.ts");
const { openDatabase } = await import("../persistence/runtime.ts");
const { Store } = await import("../domain/store.ts");

test("exact job results exclude unrelated and deleted outputs, name their titles and expose prompts only on request", async (t) => {
  const app = express();
  app.use(express.json());
  registerGalleryReadRoutes(app, {
    store: new Store(openDatabase(":memory:")),
    near: async () => null,
    similar: () => null,
    resultLink: () => "",
  });
  registerGalleryHistoryRoutes(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const item = (name: string, extra: Record<string, unknown> = {}) => ({
    jobId: "chosen",
    id: name,
    index: 0,
    status: "done",
    type: "image",
    url: `/comfy/view?filename=${name}&type=media`,
    prompt: "private prompt text",
    createdAt: "2026-01-01T00:00:00Z",
    ...extra,
  });
  fs.writeFileSync(path.join(dir, "visible.png"), "fixture");
  fs.writeFileSync(path.join(dir, "unrelated.png"), "fixture");
  const resultSet = {
    id: "series",
    title: "Test Series",
    index: 0,
    context: { notes: "A storm is coming." },
  };
  setGallery([
    item("visible.png", { resultSet, title: "Red Apple" }),
    item("deleted.png", { index: 1 }),
    // Made later, so the chosen run's result is numbered first.
    item("unrelated.png", { jobId: "other", createdAt: "2026-01-02T00:00:00Z" }),
  ]);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await fetch(`${base}/api/gallery/jobs/chosen`);
  const result = await response.json();
  // The item's id is what MCP's upscale names, and its number what the chat calls it.
  assert.deepEqual(result.items, [
    {
      id: "visible.png",
      jobId: "chosen",
      index: 0,
      number: 1,
      status: "done",
      title: "Red Apple",
      type: "image",
      url: "/comfy/view?filename=visible.png&type=media",
    },
  ]);
  const viewer = await (await fetch(`${base}/api/gallery/results/1`)).json();
  assert.equal(viewer.item.id, "visible.png");
  assert.equal(viewer.item.prompt, "private prompt text");

  const tileList = (await (await fetch(`${base}/api/gallery?tiles=1`)).json()) as {
    items: MediaItem[];
  };
  const tile = tileList.items.find(({ id }) => id === "visible.png");
  assert.equal(tile?.title, "Red Apple");
  assert.equal(tile?.prompt, undefined);
  assert.equal(tile?.resultSet?.context, undefined);
  const fullItem = await (await fetch(`${base}/api/gallery/items/visible.png`)).json();
  assert.equal(fullItem.item.prompt, "private prompt text");
  assert.deepEqual(fullItem.item.resultSet, resultSet);
  // A deleted file never falls back to its queue record or another output.
  assert.equal((await fetch(`${base}/api/gallery/results/2`)).status, 404);
  // MCP asks for the prompt and settings only to run a result again.
  const detailed = (await (await fetch(`${base}/api/gallery/jobs/chosen?settings=1`)).json()) as {
    items: MediaItem[];
  };
  assert.deepEqual(
    detailed.items.map(({ index, prompt }) => ({ index, prompt })),
    [{ index: 0, prompt: "private prompt text" }],
  );
  assert.deepEqual(detailed.items[0].resultSet, resultSet);
  assert.deepEqual(await (await fetch(`${base}/api/gallery/jobs/missing`)).json(), { items: [] });

  await t.test("a single-user review saves the rating against the local owner", async () => {
    const reviewed = await fetch(`${base}/api/gallery/library-review/visible.png`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reviewed: true, rating: "liked" }),
    });
    assert.equal(reviewed.status, 200);
    assert.deepEqual(await reviewed.json(), { ok: true });
    const saved = await (await fetch(`${base}/api/gallery/results/1`)).json();
    assert.equal(saved.item.rating, "liked");
    assert.equal(saved.item.viewed, true);
  });

  const related = (id: string, extra: Record<string, unknown>) =>
    item(id, { jobId: id, url: `/media/${id}.png`, ...extra });
  setGallery([
    related("source", {}),
    related("focus", { parentItemId: "source", resultSet }),
    related("later", { parentItemId: "focus" }),
    related("sibling", { parentItemId: "source" }),
    related("separate", { parentItemId: "source", derived: true }),
    related("set-mate", { resultSet: { ...resultSet, index: 1 } }),
    related("other-account-version", { parentItemId: "focus", ownerId: "other" }),
    related("other-account-set-mate", { resultSet, ownerId: "other" }),
    related("dream", { parentItemId: "focus", dream: { state: "unseen" } }),
  ]);
  const family = (await (await fetch(`${base}/api/gallery/items/focus/related`)).json()) as {
    items: MediaItem[];
  };
  assert.deepEqual(family.items.map(({ id }) => id).sort(), [
    "focus",
    "later",
    "set-mate",
    "sibling",
    "source",
  ]);
  assert.equal(
    (await fetch(`${base}/api/gallery/items/other-account-version/related`)).status,
    404,
  );
  setGallery([]);
  assert.deepEqual(await (await fetch(`${base}/api/gallery/jobs/chosen`)).json(), { items: [] });
});
