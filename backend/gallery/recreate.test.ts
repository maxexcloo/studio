import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import express from "express";

import type { RouteAccount } from "../domain/direct-route.ts";
import { openDatabase } from "../persistence/runtime.ts";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-recreate-"));
process.env.STUDIO_DATA_DIR = temporary;
process.env.STUDIO_MULTI_USER = "1";
const [{ registerRecreateRoute }, { Store }, { isVersion }] = await Promise.all([
  import("./recreate.ts"),
  import("../domain/store.ts"),
  import("../../shared/versions.ts"),
]);
const { setGallery } = await import("../fixtures/gallery.ts");
after(() => fs.rmSync(temporary, { recursive: true, force: true }));

const store = new Store(openDatabase(":memory:"));
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as typeof req & { studioAccount?: RouteAccount }).studioAccount = {
    userId: String(req.headers["x-user"]),
    authenticated: true,
    role: "user",
    features: { gallery: true },
  };
  next();
});
const described: string[] = [];
let caption = "A red fox sitting in snow.";
registerRecreateRoute(app, {
  store,
  describe: async (item) => {
    described.push(item.id);
    if (!caption) throw new Error("Studio couldn't describe this image.");
    return caption;
  },
});
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function call(userId: string, body: { galleryItemId: string; savedPromptOnly?: boolean }) {
  const response = await fetch(base + "/api/gallery/recreate", {
    method: "POST",
    headers: { "content-type": "application/json", "x-user": userId },
    body: JSON.stringify(body),
  });
  return {
    code: response.status,
    body: (await response.json()) as {
      jobId: string;
      sessionId: string;
      prompt: string;
      reason: string;
      error: string;
    },
  };
}

test("Recreate makes an upload the source of its runs, in one Recreate session", async () => {
  setGallery([
    {
      id: "upload",
      url: "/comfy/view?filename=upload.png",
      ownerId: "alice",
      type: "image",
      status: "done",
      uploaded: true,
      prompt: "",
      suggestedPrompt: "A lighthouse at dusk",
      createdAt: "2026-11-01T00:00:00.000Z",
    },
  ]);
  assert.equal((await call("bob", { galleryItemId: "upload" })).code, 404);
  const { sessionId, jobId, prompt } = (await call("alice", { galleryItemId: "upload" })).body;
  assert.equal(prompt, "A lighthouse at dusk");
  const source = store.job("alice", jobId);
  assert.ok(source);
  assert.equal(source.sessionId, sessionId);
  assert.equal(source.outputs[0].id, "upload");
  assert.equal(store.session("alice", sessionId)!.title, "Recreate");
  assert.deepEqual((await call("alice", { galleryItemId: "upload" })).body, {
    ok: true,
    sessionId,
    jobId,
    prompt,
  });
  // Any run from it, whatever its model or prompt, is one of its versions.
  const run = {
    operation: "image" as const,
    input: { profileId: "flux", prompt: "Something else" },
  };
  assert.equal(isVersion(run, source), true);
});

test("Recreate works from what an item without a prompt shows, captioning it only when needed", async () => {
  const item = (id: string, extra?: Record<string, unknown>) => ({
    id,
    url: `/comfy/view?filename=${id}.png`,
    ownerId: "alice",
    type: "image",
    status: "done",
    prompt: "",
    createdAt: "2026-11-01T00:00:00.000Z",
    ...extra,
  });
  setGallery([
    item("captioned", {
      uploaded: true,
      prompt: "  ",
      suggestedPrompt: "  ",
      caption: { text: "Fishing boats in pale fog." },
    }),
    item("bare", { uploaded: true }),
    item("unread"),
  ]);
  described.length = 0;
  const captioned = (await call("alice", { galleryItemId: "captioned", savedPromptOnly: true }))
    .body;
  assert.equal(captioned.prompt, "Fishing boats in pale fog.");
  assert.equal(store.job("alice", captioned.jobId)!.input.prompt, "Fishing boats in pale fog.");
  assert.deepEqual(described, []);
  const savedOnly = await call("alice", { galleryItemId: "bare", savedPromptOnly: true });
  assert.equal(savedOnly.code, 409);
  assert.equal(savedOnly.body.reason, "no-saved-prompt");
  assert.deepEqual(described, []);
  // Bob can't have Alice's image described.
  assert.equal((await call("bob", { galleryItemId: "bare" })).code, 404);
  assert.deepEqual(described, []);
  assert.equal((await call("alice", { galleryItemId: "bare" })).body.prompt, caption);
  assert.deepEqual(described, ["bare"]);
  caption = "";
  const refused = await call("alice", { galleryItemId: "unread" });
  assert.equal(refused.code, 503);
  assert.match(refused.body.error, /couldn't describe/);
});
