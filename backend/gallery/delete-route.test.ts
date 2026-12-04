import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import express from "express";

import type { RouteAccount } from "../domain/direct-route.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-gallery-delete-"));
process.env.STUDIO_DATA_DIR = dir;
process.env.STUDIO_MEDIA_DIR = dir;
process.env.STUDIO_MULTI_USER = "1";
const { setGallery, gallery: galleryRows } = await import("../fixtures/gallery.ts");
const { registerGalleryDeleteRoute } = await import("./routes.ts");
const { accountOutputSubfolder } = await import("../account/account-ownership.ts");
const { mediaUrls } = await import("../persistence/media-paths.ts");

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const userId = String(req.headers["x-user"]);
  const role = String(req.headers["x-role"] || "user");
  (req as typeof req & { studioAccount?: RouteAccount }).studioAccount = {
    userId,
    role,
    authenticated: true,
    features: { gallery: true },
  };
  next();
});
const deleted: [string, (string | undefined)[]][] = [];
registerGalleryDeleteRoute(app, {
  deleted: (req, items) =>
    deleted.push([req.studioAccount!.userId, items.map((item) => item.jobId)]),
});
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/gallery`;
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A finished item with its file: its ID is its URL, with the account's subfolder escaped (`%2F`). */
function finishedItem(ownerId: string, name: string) {
  const subfolder = accountOutputSubfolder(ownerId);
  fs.mkdirSync(path.join(dir, subfolder), { recursive: true });
  const file = path.join(dir, subfolder, `${name}_00001_.png`);
  fs.writeFileSync(file, "fixture");
  const { url } = mediaUrls(path.basename(file), subfolder);
  return { file, item: { id: url, url, jobId: name, status: "done", type: "image", ownerId } };
}

test("an account deletes its own finished item by its URL ID; another owner's stays", async () => {
  const { file, item } = finishedItem("alice", "mvzvoi1l-cb839ee3-image");
  assert.match(item.url, /%2F/);
  setGallery([item]);
  const remove = async (user: string) =>
    (
      await fetch(`${base}/delete`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-user": user },
        body: JSON.stringify({ ids: [item.id] }),
      })
    ).json();

  assert.deepEqual((await remove("bob")).removed, []);
  assert.equal(galleryRows().length, 1);

  assert.deepEqual((await remove("alice")).removed, [item.id]);
  assert.equal(galleryRows().length, 0);
  assert.equal(fs.existsSync(file), false);
  // Only the owner's own deletion is heard, for the taste profile.
  assert.deepEqual(deleted.at(-1), ["alice", ["mvzvoi1l-cb839ee3-image"]]);
});

test("one request deletes many of the account's own items and leaves another owner's", async () => {
  const own = Array.from({ length: 300 }, (_, index) => finishedItem("alice", `own-${index}`));
  const other = finishedItem("bob", "other");
  setGallery([...own, other].map(({ item }) => item));
  const ids = [...own, other].map(({ item }) => item.id);

  const response = await fetch(`${base}/delete`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user": "alice" },
    body: JSON.stringify({ ids }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.removed, ids.slice(0, own.length));
  assert.equal(result.files.deleted, own.length);
  assert.deepEqual(galleryRows(), [other.item]);
  assert.equal(
    own.some(({ file }) => fs.existsSync(file)),
    false,
  );
  assert.equal(fs.existsSync(other.file), true);
});

test("only an administrator sees each account's gallery and usage, and deletes another account's gallery", async () => {
  const alice = [finishedItem("alice", "alice-one"), finishedItem("alice", "alice-two")];
  const bob = finishedItem("bob", "bob-one");
  const upscale = finishedItem("bob", "bob-upscale");
  const disliked = finishedItem("alice", "alice-disliked");
  // Only Bob's image is from the last 30 days; storage counts every listed file and its upscale
  // ("fixture", 7 bytes each).
  Object.assign(bob.item, {
    createdAt: new Date().toISOString(),
    durationMs: 60_000,
    upscale: { url: upscale.item.url },
  });
  Object.assign(disliked.item, { rating: "disliked" });
  setGallery([...alice, bob, disliked].map(({ item }) => item));
  const as = (user: string, role = "user") => ({ "x-user": user, "x-role": role });

  const peek = await fetch(`${base}/owners`, { headers: as("bob") });
  assert.equal(peek.status, 403);
  const refused = await fetch(`${base}/owners/alice`, { method: "DELETE", headers: as("bob") });
  assert.equal(refused.status, 403);
  assert.equal(galleryRows().length, 4);

  const counts = await fetch(`${base}/owners`, { headers: as("admin", "administrator") });
  const usage = { videos: 0, cloudJobs: 0 };
  assert.deepEqual((await counts.json()).owners, {
    alice: { items: 2, images: 0, gpuMs: 0, bytes: 14, ...usage },
    bob: { items: 1, images: 1, gpuMs: 60_000, bytes: 14, ...usage },
  });
  const removed = await fetch(`${base}/owners/alice`, {
    method: "DELETE",
    headers: as("admin", "administrator"),
  });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).removed, 2);
  assert.deepEqual(
    galleryRows().filter((item) => item.ownerId === "bob"),
    [bob.item],
  );
  assert.equal(
    alice.some(({ file }) => fs.existsSync(file)),
    false,
  );
  assert.equal(fs.existsSync(bob.file), true);
});
