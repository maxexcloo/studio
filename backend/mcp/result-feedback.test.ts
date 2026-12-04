import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import express from "express";
import sharp from "sharp";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-result-feedback-"));
process.env.STUDIO_DATA_DIR = dataDir;
process.env.STUDIO_MULTI_USER = "1";
const { createLocalAccount } = await import("../account-store.ts");
const { directRoute } = await import("../domain/direct-route.ts");
const { Store } = await import("../domain/store.ts");
const { setGallery } = await import("../fixtures/gallery.ts");
const { registerGalleryReadRoutes } = await import("../gallery/routes.ts");
const { addGalleryItems, hideGalleryItems, setGalleryRatings } =
  await import("../gallery/store.ts");
const { mediaPath, mediaSubfolder, mediaUrls } = await import("../persistence/media-paths.ts");
const { openDatabase } = await import("../persistence/runtime.ts");
const { runtimeMigrations } = await import("../runtime-migrations.ts");
const { McpMedia } = await import("./media.ts");
const { publicResultPage } = await import("./public-pages.ts");
const { registerResultTools } = await import("./results.ts");
const { createMcpDomainRequest, resolveSignedMcpResult } = await import("./studio-requests.ts");

test("MCP reads current ratings through the production gallery route without exposing hidden outputs", async (t) => {
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const alice = await createLocalAccount({
    username: "alice",
    password: "fixture-password",
    role: "administrator",
  });
  const bob = await createLocalAccount({
    username: "bob",
    password: "fixture-password",
    role: "administrator",
  });
  const jobId = "feedback-job";
  const scope = "feedback-chat";
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "white" } })
    .png()
    .toBuffer();
  const output = (
    index: number,
    extra: { ownerId?: string; missing?: boolean } & Record<string, unknown> = {},
  ) => {
    const ownerId = extra.ownerId || alice.id;
    const filename = `feedback-${index}.png`;
    const subfolder = mediaSubfolder(ownerId);
    const file = mediaPath(filename, subfolder);
    assert.ok(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!extra.missing) fs.writeFileSync(file, png);
    return {
      id: `${jobId}-${index}`,
      jobId,
      index,
      ownerId,
      status: "done",
      type: "image",
      prompt: "A harbour",
      width: 8,
      height: 8,
      settings: { profileId: "fixture-profile" },
      createdAt: "2026-11-01T00:00:00.000Z",
      ...mediaUrls(filename, subfolder),
      ...extra,
    };
  };
  const items = [
    output(0, { rating: "liked" }),
    output(1, { rating: "disliked" }),
    output(2),
    output(3, { ownerId: bob.id, rating: "liked" }),
    output(4, { dream: { state: "unseen" }, rating: "disliked" }),
    output(5, { dream: { state: "discarded" }, rating: "disliked" }),
    output(6, { rating: "disliked" }),
    output(7, { missing: true, rating: "liked" }),
  ];
  setGallery(items);
  hideGalleryItems([items[6]]);
  const app = express();
  registerGalleryReadRoutes(app, {
    store: new Store(openDatabase(":memory:")),
    near: async () => null,
    similar: () => assert.fail("No similarity search is expected"),
    resultLink: () => assert.fail("No gallery link is expected"),
  });
  // Gallery and file reads use production routes; status, catalogue and comparisons are fixtures.
  directRoute(app, "GET", "/api/jobs/:id", () => ({
    status: 200,
    payload: { status: "done", kind: "image", outputs: [] },
  }));
  directRoute(app, "GET", "/api/models", () => ({ status: 200, payload: { profiles: [] } }));
  directRoute(app, "GET", "/api/comparisons", () => ({
    status: 200,
    payload: { comparisons: [] },
  }));
  const media = new McpMedia({
    dataDir,
    publicUrl: "https://studio.example.test",
    signingKey: "fixture-key",
    domainRequest: createMcpDomainRequest({
      app,
      admit: async () => assert.fail("No generation is expected"),
      ownsItem: () => false,
    }),
    resolveSignedResult: resolveSignedMcpResult,
  });
  for (const owner of [alice.id, bob.id]) media.credentials.set(owner, { internal: true });
  media.adopt(alice.id, scope, { jobs: [jobId] });
  type RatedOutput = { output_index: number; rating: string; ref: string };
  type Reply = {
    content: { text: string }[];
    structuredContent: { outputs: RatedOutput[]; results: { outputs: RatedOutput[] }[] };
  };
  type Action = (args: Record<string, unknown>) => Promise<Reply>;
  const tools = new Map<string, Action>();
  registerResultTools({
    tool: (_server, name, _title, _description, _schema, action) =>
      tools.set(name, action as unknown as Action),
    server: new McpServer({ name: "result-feedback", version: "1.0.0" }),
    media,
    actor: { owner: alice.id, refs: scope },
    resolveOutput: (value, signal) => media.resolve(alice.id, scope, value, { signal }),
    reviewWaitSeconds: 0,
  });
  type GalleryPage = {
    items: { id: string; index?: number; url: string; rating?: string; prompt?: string }[];
  };
  const read = (query = ""): Promise<GalleryPage> =>
    media.request("GET", `/api/gallery/jobs/${jobId}${query}`, undefined, alice.id);
  assert.deepEqual(
    (await read()).items.map(({ index, rating }) => [index, rating]),
    [
      [0, "liked"],
      [1, "disliked"],
      [2, undefined],
    ],
  );
  assert.equal((await read()).items[0].prompt, undefined);
  assert.equal((await read("?settings=1")).items[0].prompt, "A harbour");
  const results = await tools.get("result")!({ job_id: jobId, wait_seconds: 0 });
  assert.deepEqual(
    results.structuredContent.outputs.map(({ output_index, rating }) => [output_index, rating]),
    [
      [0, "liked"],
      [1, "disliked"],
      [2, "unrated"],
    ],
  );
  const refs = results.structuredContent.outputs.map(({ ref }) => ref);
  assert.equal(new Set(refs).size, 3);
  assert.equal((await media.source(alice.id, jobId, 1)).rating, "disliked");
  const review = await tools.get("review")!({ job_id: jobId, output_index: 1 });
  assert.match(review.content[0].text, /"output_index":1,"rating":"disliked"/);
  const token = media.url(alice.id, jobId, 1).split("/").at(-1);
  assert.ok(token);
  const claims = media.links.claims(token);
  assert.ok(claims.jobId !== undefined && claims.index !== undefined);
  const signed = await media.signedResult(claims.owner, claims.jobId, claims.index);
  assert.ok(signed?.file);
  assert.deepEqual(fs.readFileSync(signed.file), png);
  assert.deepEqual((await media.download(alice.id, jobId, 1)).content, png);

  setGalleryRatings([items[0].id], "disliked");
  setGalleryRatings([items[1].id], null);
  assert.deepEqual(
    (await read()).items.map(({ rating }) => rating),
    ["disliked", undefined, undefined],
  );
  const all = await tools.get("result")!({ job_id: "all", wait_seconds: 0 });
  assert.deepEqual(
    all.structuredContent.results[0].outputs.map(({ ref, rating }) => [ref, rating]),
    [
      [refs[0], "disliked"],
      [refs[1], "unrated"],
      [refs[2], "unrated"],
    ],
  );
  const broad: GalleryPage = await media.request("GET", "/api/gallery", undefined, alice.id);
  assert.deepEqual(
    broad.items.map(({ index }) => index),
    [1, 2],
  );
  assert.deepEqual(
    (await media.request("GET", "/api/gallery/jobs/missing", undefined, alice.id)).items,
    [],
  );
  assert.deepEqual(
    (
      (await media.request("GET", `/api/gallery/jobs/${jobId}`, undefined, bob.id)) as GalleryPage
    ).items.map(({ index }) => index),
    [3],
  );
  await assert.rejects(media.result(bob.id, jobId), /this account/);
  for (const index of [3, 4, 5, 6, 7]) {
    assert.equal(await resolveSignedMcpResult(alice.id, jobId, index), null);
    await assert.rejects(media.source(alice.id, jobId, index), /available output/);
  }
  hideGalleryItems([items[1]]);
  assert.equal(await resolveSignedMcpResult(claims.owner, claims.jobId, claims.index), null);
  await assert.rejects(media.download(alice.id, jobId, 1), /available output/);

  const legacyJob = "legacy-job-22";
  const { index: _firstIndex, ...first } = output(10, { jobId: legacyJob, id: legacyJob });
  const { index: _secondIndex, ...second } = output(11, { jobId: legacyJob, id: `${legacyJob}-2` });
  const current = output(12, { jobId: legacyJob, index: 3 });
  addGalleryItems([first, second, current]);
  media.adopt(alice.id, scope, { jobs: [legacyJob] });
  const legacyRead = (): Promise<GalleryPage> =>
    media.request("GET", `/api/gallery/jobs/${legacyJob}`, undefined, alice.id);
  const before = (await legacyRead()).items;
  const knownIndexes = new Map([
    [first.id, 0],
    [second.id, 2],
    [current.id, 3],
  ]);
  assert.deepEqual(
    before.map(({ index }) => index),
    [undefined, undefined, 3],
  );

  const link = (index: number) =>
    media.links.seal("v2", {
      audience: media.publicUrl,
      owner: alice.id,
      jobId: legacyJob,
      index,
    });
  const open = (token: string) => {
    const { owner, jobId, index } = media.links.claims(token);
    assert.ok(jobId !== undefined && index !== undefined);
    return media.signedResult(owner, jobId, index);
  };
  const working = link(3);
  const old = link(2);
  const original = await open(working);
  // Watch pages used the historical indexes. Direct signed reads already required a saved index.
  await assert.rejects(open(old), /unavailable/);
  const watch = media.links.seal("p2", {
    audience: media.publicUrl,
    owner: alice.id,
    jobId: legacyJob,
    page: true,
  });
  const watchClaims = media.links.claims(watch);
  const request = media.request.bind(media);
  const legacy = t.mock.method(media, "request", async (...args: Parameters<typeof request>) => {
    const payload = await request(...args);
    return args[1] === `/api/gallery/jobs/${legacyJob}`
      ? { items: before.map((item) => ({ ...item, index: knownIndexes.get(item.id) })) }
      : payload;
  });
  const legacyPage = await publicResultPage(media, watchClaims, { internal: true });
  legacy.mock.restore();
  const legacyHrefs = (page: string) =>
    [...page.matchAll(/<a href="([^"]+)"><img/g)].map(([, href]) => href);
  assert.equal(legacyHrefs(legacyPage).length, 3);

  const step = "gallery-output-indexes-v1";
  const plan = (await runtimeMigrations(dataDir, { online: true }))[step];
  assert.deepEqual(plan, { missing: 2, updates: 2, conflicts: [], applied: false });
  assert.deepEqual((await legacyRead()).items, before);
  assert.deepEqual((await runtimeMigrations(dataDir, { apply: true, online: true }))[step], {
    ...plan,
    applied: true,
  });
  const after = (await legacyRead()).items;
  const outputSlots = (items: GalleryPage["items"]) =>
    items.map(({ id, index, url }) => ({ id, index, url }));
  assert.deepEqual(
    outputSlots(after),
    outputSlots(before.map((item) => ({ ...item, index: knownIndexes.get(item.id) }))).sort(
      (a, b) => a.index! - b.index!,
    ),
  );
  assert.deepEqual(await open(working), original);
  assert.equal((await open(old)).file, mediaPath("feedback-11.png", mediaSubfolder(alice.id)));
  assert.deepEqual(
    legacyHrefs(await publicResultPage(media, watchClaims, { internal: true })).sort(),
    legacyHrefs(legacyPage).sort(),
  );
  assert.deepEqual((await runtimeMigrations(dataDir, { apply: true, online: true }))[step], {
    missing: 0,
    updates: 0,
    conflicts: [],
    applied: false,
  });
});
