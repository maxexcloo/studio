import assert from "node:assert/strict";
import { fork } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import express from "express";
import sharp from "sharp";

import { composePrompt, withCharacter } from "../../shared/characters.ts";
import { compareVariants, letter } from "../../shared/compare.ts";
import { pausedReason } from "../../shared/queue.ts";
import { registerQueueRoutes } from "../domain/routes.ts";
import { Store } from "../domain/store.ts";
import { startDemoWorker } from "../fixtures/demo-worker.js";
import { fakeKubernetes } from "../fixtures/fake-kubernetes.ts";
import { fakeStudio } from "../fixtures/fake-studio.js";
import { temporaryFolder } from "../fixtures/temporary.js";
import { mcpOwnership } from "../persistence/mcp-ownership.ts";
import { runtimeDatabase, savedDocument } from "../persistence/runtime.ts";
import { RuntimeController } from "../runtime/controller.ts";
import { KubernetesEngine } from "../runtime/kubernetes.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-mcp-integration-runtime-");
const { withPreferredDefaults } = await import("../model/catalogue.js");
const { createGuideLog, registerGenerateTools } = await import("./generate.js");
const { presetPlacement } = await import("./gpu.js");
const { registerMcpRoutes } = await import("./mcp.js");
const { McpMedia } = await import("./media.js");

const ownership = (dataDir) => mcpOwnership(runtimeDatabase(dataDir));
const mediaKey = "fixture-media-credential";
const controlKey = "fixture-control-credential";
/** Studio's runtime over a fake cluster: two GPUs; `running` start with a ready pod. */
function fixtureRuntime(running = ["comfyui-image", "radiance-mxfp4"]) {
  const catalogue = [
    ["comfyui-image", "image", 1],
    ["comfyui-video", "video", 1],
    ["comfyui-video-tp2", "video", 2],
    // Workloads that run images and serve local text.
    ["radiance-mxfp4", "image", 1, ["image", "text"]],
    ["radiance-flashnext", "image", 2, ["image", "text"]],
    ["gemma-31b", "image", 1, ["image", "text"]],
  ];
  const kube = fakeKubernetes(
    catalogue.map(([id]) => ({
      namespace: "gpu",
      name: id,
      replicas: running.includes(id) ? 1 : 0,
    })),
  );
  const runtime = new RuntimeController({
    engine: new KubernetesEngine(kube.request),
    workloads: catalogue.map(([id, kind, gpus, capabilities]) => ({
      id,
      label: id,
      kind,
      ...(capabilities ? { capabilities } : {}),
      namespace: "gpu",
      deployment: id,
      pool: "gpu",
      gpus,
      url: `http://${id}.invalid`,
    })),
    pools: { gpu: 2 },
    sleep: async () => kube.tick(),
  });
  return { kube, runtime };
}
const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#537c90" } })
  .png()
  .toBuffer();
const imageProfile = {
  id: "fixture-image",
  kind: "image",
  family: "flux",
  label: "Fixture Image",
  model: "fixture-image.safetensors",
  workflow: "fixture-image",
  ready: true,
  description: "Use natural language for subject, composition and lighting.",
  capabilities: { negativePrompt: true, cfg: true, denoise: true, sampler: true, scheduler: true },
  constraints: { cfg: { min: 0, max: 20 }, denoise: { min: 0, max: 1 } },
  defaults: { width: 768, height: 512, count: 8, steps: 8, cfg: 0 },
  options: {
    loras: [
      "fixture-effect.safetensors",
      "fixture-unknown.safetensors",
      "fixture-other.safetensors",
      "fixture-turbo.safetensors",
    ],
    samplers: ["euler", "dpmpp_2m"],
    schedulers: ["simple"],
  },
  mediaInputs: [{ id: "reference", kind: "image", min: 0, max: 1, required: false }],
};
const loraInfo = {
  "fixture-effect.safetensors": {
    families: ["flux"],
    base: "FLUX.1",
    triggers: ["glowfx"],
    title: "Glow Effect",
    description: "Adds a soft neon glow.",
    sourceUrl: "https://civitai.example.test/models/1",
    strengthRange: { min: 0.2, max: 1.2, step: 0.1, default: 0.8 },
  },
  "fixture-unknown.safetensors": { families: [], base: "", triggers: [] },
  "fixture-other.safetensors": { families: ["sdxl"], base: "SDXL", triggers: ["sdxlonly"] },
  "fixture-turbo.safetensors": {
    families: ["flux"],
    base: "FLUX.1",
    triggers: [],
    role: "acceleration",
  },
};
const videoProfile = {
  ...imageProfile,
  id: "fixture-video",
  kind: "video",
  label: "Fixture Video",
  family: "minimax_h3",
  model: "fixture-video",
  workflow: "fixture-video",
  defaults: { width: 1280, height: 720, count: 1, steps: 12 },
  mediaInputs: [],
};

async function fixture(
  t,
  {
    reviewWaitSeconds = 0,
    // When each job is expected to end, as Studio's progress reports it; none by default.
    jobEtaMs,
    // How many jobs run before each new one, for a queue whose end Studio can't schedule.
    jobAhead,
    generateDedupeMs = 0,
    environment: extra = {},
    dataDir: existingDir,
    enabled = true,
    accountMode = false,
    authenticateAccountToken = () => null,
    authenticateGatewayIdentity,
    noteGatewayIdentity,
    resolveSignedResult,
    gatewayAdminTools,
    allowedHost,
    accountPreferences,
    control = fixtureRuntime(),
  } = {},
) {
  const dataDir = existingDir || fs.mkdtempSync(path.join(os.tmpdir(), "studio-native-mcp-"));
  const app = express();
  app.use(express.json({ limit: "30mb" }));
  const requests = [];
  const jobs = new Map();
  const assets = new Map();
  // The gallery's uploads, newest first; `owner` is the account the studio saw send each.
  const uploads = [];
  const uploader = (req) =>
    String(req.headers["x-studio-account"] || req.headers.authorization || "");
  const submitted = [];
  const downloads = [];
  let comparisons = [];
  // Studio's result numbers (domain/result-numbers.ts): one per output, per account, in the order first shown.
  const counts = new Map();
  const numbered = (job, index = 0) => {
    job.numbers ||= [];
    if (!job.numbers[index]) {
      const next = (counts.get(job.owner || "") || 0) + 1;
      counts.set(job.owner || "", next);
      job.numbers[index] = next;
    }
    return job.numbers[index];
  };
  let failAfter = Infinity;
  let failResponse = [503, { error: "Fixture backend offline" }];
  let completeOnSubmit = false;
  let jobLookupFails = false;
  let deduplicateUploads = false;
  let profiles = [
    structuredClone(imageProfile),
    structuredClone(videoProfile),
    { ...imageProfile, id: "not-ready", ready: false },
  ];
  let base;
  let defaults = { image: imageProfile.id, video: videoProfile.id };
  let visibleTo = null;
  let backends;
  app.use("/api", (req, _res, next) => {
    requests.push({
      path: req.path,
      query: { ...req.query },
      method: req.method,
      body: req.body,
      authorization: req.headers.authorization,
      account: req.headers["x-studio-account"],
    });
    next();
  });
  app.get("/api/access/status", (_req, res) => res.json({ signedIn: true }));
  app.get("/api/loras/info", (_req, res) => res.json({ ok: true, loras: loraInfo }));
  app.post("/api/generate", async (req, res) => {
    if (submitted.length >= failAfter) return res.status(failResponse[0]).json(failResponse[1]);
    if (req.body.prompt === "refuse with reason")
      return res
        .status(400)
        .json({ ok: false, error: "Fixture LoRA supports strength 0.2 to 1.2." });
    submitted.push(req.body);
    const id = req.body.clientJobId || `fixture-job-${submitted.length}`;
    jobs.set(id, {
      id,
      status: completeOnSubmit ? "done" : "running",
      kind: req.body.kind,
      outputs: completeOnSubmit ? [{ url: "/comfy/view?filename=immediate.png" }] : [],
      settings: req.body,
      ...(jobEtaMs === undefined ? {} : { progress: { endsAt: Date.now() + jobEtaMs } }),
      ...(jobAhead === undefined ? {} : { status: "queued", ahead: jobAhead, progress: undefined }),
    });
    const job = jobs.get(id);
    job.owner = uploader(req);
    const items = Array.from({ length: Number(req.body.count) || 1 }, (_, index) => ({
      jobId: id,
      index,
      number: numbered(job, index),
    }));
    res.json({ jobId: id, status: "queued", items });
  });
  app.get("/api/results/:number", (req, res) => {
    for (const job of jobs.values()) {
      if ((job.owner || "") !== uploader(req)) continue;
      const index = (job.numbers || []).indexOf(Number(req.params.number));
      if (index >= 0) return res.json({ jobId: job.id, index });
    }
    res.status(404).json({ error: `There is no result #${req.params.number}.` });
  });
  app.post("/api/comparisons", (req, res, next) => {
    if (req.body.itemIds) return next();
    return res.status(201).json({ id: `fixture-comparison-${req.body.jobIds.join("-")}` });
  });
  app.get("/api/comparisons", (req, res) => {
    const ids = String(req.query.jobIds || "").split(",");
    res.json({
      comparisons: comparisons.filter((comparison) =>
        req.query.jobIds
          ? comparison.variants.some(({ jobId }) => ids.includes(jobId))
          : comparison.variants.every(({ jobId }) => jobs.get(jobId)?.owner === uploader(req)),
      ),
    });
  });
  // Studio's estimate for a set: jobEtaMs per run once given, like a model with trusted timings.
  app.get("/api/estimate", (req, res) =>
    res.json({ ok: true, ...(jobEtaMs ? { ms: jobEtaMs * Number(req.query.runs) } : {}) }),
  );
  app.get("/api/jobs/:id", (req, res) =>
    jobLookupFails
      ? res.status(503).json({ error: "Fixture result retrieval offline" })
      : res.json(jobs.get(req.params.id) || { status: "missing" }),
  );
  let queue = { jobs: [], paused: { mine: false, all: false } };
  app.get("/api/queue", (_req, res) => res.json(queue));
  app.post("/api/jobs/:id/cancel", (req, res) => {
    const job = jobs.get(req.params.id);
    if (job) job.status = "cancelled";
    res.json({ ok: true });
  });
  // Like the studio's gallery list, newest first: `type`, `rating` and every word of `q` in the
  // title or prompt narrow it, and work still running always shows.
  app.get("/api/gallery", (req, res) => {
    const terms = String(req.query.q || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    // Uploads alone, the caller's own, by file name.
    if (req.query.uploads === "1")
      return res.json({
        items: uploads.filter(
          (item) =>
            item.owner === uploader(req) &&
            terms.every((term) => item.filename.toLowerCase().includes(term)),
        ),
      });
    // Pages of `limit` from `cursor` (the next item's place), with the match count.
    const all = [...jobs.values()]
      .reverse()
      .flatMap(
        (job) =>
          job.gallery ??
          (job.status === "done"
            ? job.outputs.map((output, index) => ({
                id: `${job.id}:${index}`,
                jobId: job.id,
                index,
                number: numbered(job, index),
                status: "done",
                type: job.kind,
                prompt: job.settings?.prompt,
                ...(job.title ? { title: job.title } : {}),
                ...(job.rating ? { rating: job.rating } : {}),
                ...(job.caption ? { caption: job.caption } : {}),
                settings: job.settings,
                ...output,
              }))
            : [{ id: `${job.id}:pending`, jobId: job.id, status: "pending", type: job.kind }]),
      )
      .filter(
        (item) =>
          item.status === "pending" ||
          ((!req.query.type || item.type === req.query.type) &&
            (!req.query.rating || item.rating === req.query.rating) &&
            terms.every((term) =>
              `${item.title || ""} ${item.prompt || ""}`.toLowerCase().includes(term),
            )),
      );
    const from = Number(req.query.cursor || 0);
    const to = from + (Number(req.query.limit) || 200);
    res.json({
      items: all.slice(from, to),
      hasMore: to < all.length,
      nextCursor: to < all.length ? String(to) : "",
      totalApprox: all.length,
    });
  });
  app.get("/api/gallery/jobs/:id", (req, res) => {
    const job = jobs.get(req.params.id);
    if (job?.owner && job.owner !== uploader(req)) return res.json({ items: [] });
    // Like the studio's gallery record: the prompt and generation settings only on request.
    const body = job?.settings || {};
    const recorded =
      req.query.settings === "1"
        ? {
            prompt: body.prompt,
            negative: body.negative || "",
            width: body.width,
            height: body.height,
            settings: {
              profileId: body.profileId,
              steps: body.steps,
              ...(body.resolution ? { resolution: body.resolution } : {}),
              ...(body.resolutionTier ? { resolutionTier: body.resolutionTier } : {}),
              cfg: body.cfg,
              sampler: body.sampler || "",
              scheduler: body.scheduler || "",
              seed: body.seed || "Random",
              referenceAssets: body.referenceAssets || [],
              ...(body.audioGuide ? { audioGuide: body.audioGuide } : {}),
              ...(body.loras?.length ? { loras: body.loras } : {}),
            },
            ...(body.assistant ? { assistant: body.assistant } : {}),
            ...(body.resultSet ? { resultSet: body.resultSet } : {}),
          }
        : {};
    res.json({
      items: !job
        ? []
        : (job.gallery ??
          (job.status === "done"
            ? job.outputs.map((output, index) => ({
                id: `${job.id}-${index}`,
                jobId: job.id,
                index,
                number: numbered(job, index),
                status: "done",
                type: job.kind,
                ...recorded,
                ...output,
              }))
            : [])),
    });
  });
  app.post("/api/reference-assets/upload", (req, res) => {
    const filename = req.body.upload.name;
    const asset = {
      id: deduplicateUploads ? "fixture-shared-asset" : `fixture-asset-${assets.size + 1}`,
      name: filename,
      source: "upload",
      mime: "image/png",
      url: "/fixture-reference.png",
    };
    assets.set(asset.id, asset);
    // Listed under the gallery's Uploads for the account that sent it.
    uploads.unshift({
      id: `upload-${asset.id}`,
      assetId: asset.id,
      owner: uploader(req),
      uploaded: true,
      status: "done",
      type: "image",
      filename,
    });
    res.json({ asset });
  });
  // A generation, upload or video frame as a gallery reference.
  app.post("/api/reference-assets/from-gallery", express.json(), (req, res) => {
    const upload = uploads.find((item) => item.id === req.body.galleryItemId);
    const asset = upload
      ? assets.get(upload.assetId)
      : {
          id:
            req.body.frame === undefined
              ? `fixture-reference-${req.body.galleryItemId}`
              : `fixture-frame-${req.body.galleryItemId}-${req.body.frame}`,
          source: "generation",
          galleryItemId: req.body.galleryItemId,
        };
    assets.set(asset.id, asset);
    res.json({ ok: true, asset });
  });
  app.get("/api/reference-assets", (_req, res) =>
    res.json({ items: [...assets.values()], hasMore: false }),
  );
  app.get("/api/reference-assets/:id", (req, res) =>
    res.json({ asset: assets.get(req.params.id) }),
  );
  app.get("/api/reference-assets/:id/media", (_req, res) => res.type("png").send(png));
  app.post("/api/reference-assets/:id/subject-mask", (_req, res) => res.type("png").send(png));
  // The account's character cards (backend/cards.js), set by a test.
  const characters = [];
  const outfits = [];
  const scenes = [];
  app.get("/api/characters", (_req, res) => res.json({ characters }));
  app.get("/api/outfits", (_req, res) => res.json({ outfits }));
  app.get("/api/scenes", (_req, res) => res.json({ scenes }));
  app.post("/api/characters/:id/sheet", (req, res) => {
    characters.find((card) => card.id === req.params.id).sheet = { status: "making" };
    res.json({ ok: true, jobId: "sheet-job", profile: "Qwen-Image 2.1" });
  });
  app.get("/comfy/view", (req, res) => {
    downloads.push(req.originalUrl);
    res.type("png").send(png);
  });
  const environment = {
    ...(enabled ? { STUDIO_MCP_API_KEY: mediaKey } : {}),
    STUDIO_MCP_PUBLIC_URL: "https://studio.example.test",
    ...extra,
  };
  const mcp = await registerMcpRoutes(app, {
    baseUrl: () => base,
    domainRequest: fakeStudio(() => base),
    dataDir,
    environment,
    runtime: control.runtime,
    accountMode,
    authenticateAccountToken,
    reviewWaitSeconds,
    generateDedupeMs,
    ...(authenticateGatewayIdentity ? { authenticateGatewayIdentity } : {}),
    ...(noteGatewayIdentity ? { noteGatewayIdentity } : {}),
    ...(gatewayAdminTools ? { gatewayAdminTools } : {}),
    ...(allowedHost ? { allowedHost } : {}),
    ...(accountPreferences ? { accountPreferences } : {}),
    // Like Studio's queue: failed direct cloud video jobs since a time.
    cloudVideoFailures: (since) =>
      [...jobs.values()]
        .filter(
          (job) =>
            job.provider === "cliproxyapi" &&
            job.kind === "video" &&
            job.status === "failed" &&
            Date.parse(job.updatedAt) >= since,
        )
        .map((job) => ({ reason: job.error, at: Date.parse(job.updatedAt) })),
    resolveSignedResult,
  });
  // Registered after MCP, as in the studio, so a rescan reaches MCP's cache invalidation.
  // The studio limits each account's catalogue to its access profile and puts its defaults on the
  // side Studio's default model runs on (model/catalogue.js).
  app.get("/api/models", (req, res) =>
    res.json(
      withPreferredDefaults({
        profiles: visibleTo
          ? profiles.filter((profile) =>
              visibleTo(req.headers["x-ai-user-id"] || req.headers.authorization, profile),
            )
          : profiles,
        defaults: { imageModel: defaults.image, videoModel: defaults.video },
        ...(backends ? { backends } : {}),
      }),
    ),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const clients = [];
  t.after(async () => {
    await Promise.allSettled(clients.map((client) => client.close()));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (!existingDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    app,
    assets,
    characters,
    outfits,
    scenes,
    uploads,
    base,
    mcp,
    kube: control.kube,
    runtime: control.runtime,
    dataDir,
    downloads,
    environment,
    jobs,
    requests,
    submitted,
    numbered,
    owner: uploader,
    failAfter: (count, status, body) => {
      failAfter = count;
      if (status) failResponse = [status, body];
    },
    completeOnSubmit: () => {
      completeOnSubmit = true;
    },
    comparisons: (records) => {
      comparisons = records;
    },
    jobLookupFails: (value) => {
      jobLookupFails = value;
    },
    queue: (value) => {
      queue = value;
    },
    deduplicateUploads: () => {
      deduplicateUploads = true;
    },
    // A model change reaches the studio as a rescan, which refreshes MCP's cached catalogues.
    // `videoAvailable` is the studio's report of whether its local video worker answered.
    profiles: async (value, { defaults: chosen, visibleTo: filter, videoAvailable } = {}) => {
      profiles = value;
      if (chosen) defaults = chosen;
      if (filter) visibleTo = filter;
      if (videoAvailable !== undefined)
        backends = { video: { configured: true, available: videoAvailable } };
      await fetch(`${base}/api/models`);
    },
    client: async (user = "alice", key = mediaKey) => {
      const client = new Client(
        { name: "studio-integration-fixture", version: "1.0.0" },
        { capabilities: {} },
      );
      clients.push(client);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
          requestInit: {
            headers: { Authorization: `Bearer ${key}`, ...(user ? { "x-ai-user-id": user } : {}) },
          },
        }),
      );
      return client;
    },
  };
}

test("a headerless client connects at /mcp/<token>, and a URL carries only a personal account token", async (t) => {
  const token = "account-mcp-token-that-is-long-enough-for-the-fixture";
  const account = {
    userId: "url-token-account",
    role: "user",
    authenticated: true,
    generationProfiles: [imageProfile.id],
    features: {},
  };
  const f = await fixture(t, {
    enabled: false,
    accountMode: true,
    authenticateAccountToken: (value) => (value === token ? account : null),
  });
  const post = (url, headers = {}) =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
  // The token in the path is the whole credential, for a client (a Grok connector) that can send no headers.
  assert.equal((await post(`${f.base}/mcp/${token}`)).status, 200);
  // The shared gateway and control keys are header-only: in a URL they are just an unknown token.
  for (const value of [mediaKey, controlKey, "not-a-real-token"])
    assert.equal((await post(`${f.base}/mcp/${value}`)).status, 401);
  // A header still decides: a wrong one is refused even beside a valid path token.
  assert.equal(
    (await post(`${f.base}/mcp/${token}`, { authorization: "Bearer not-a-real-token" })).status,
    401,
  );
  const client = new Client({ name: "studio-url-token-fixture", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`${f.base}/mcp/${token}`)));
  const result = await generate(client);
  assert.equal(
    f.requests.find((request) => request.path === "/generate")?.authorization,
    `Bearer ${token}`,
  );
  assert.equal(ownership(f.dataDir).jobOwner(jobId(result)), "url-token-account");
});

test("the public MCP host takes only personal account tokens, and private hosts keep the shared keys", async (t) => {
  const token = "account-mcp-token-that-is-long-enough-for-the-fixture";
  const account = {
    userId: "public-host-account",
    role: "user",
    authenticated: true,
    generationProfiles: [imageProfile.id],
    features: {},
  };
  const f = await fixture(t, {
    accountMode: true,
    environment: adminEnvironment,
    authenticateAccountToken: (value) => (value === token ? account : null),
    authenticateGatewayIdentity: (user) => (user === "librechat-linked" ? account : null),
    // As deployed, the public host is also an allowed private host; the public rule wins.
    allowedHost: () => true,
  });
  // Fetch normalises Host, so use the native HTTP client.
  const post = (host, key, url = "/mcp") =>
    new Promise((resolve, reject) => {
      const request = http.request(
        f.base + url,
        {
          method: "POST",
          headers: {
            host,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "x-ai-user-id": "librechat-linked",
            "x-ai-user-email": "linked@example.test",
            ...(key ? { authorization: `Bearer ${key}` } : {}),
          },
        },
        (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => (body += chunk));
          response.once("end", () => resolve({ status: response.statusCode, body }));
        },
      );
      request.once("error", reject);
      request.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    });
  const refused = await post("studio.example.test", "not-a-real-token");
  assert.equal(refused.status, 401);
  // The shared keys are refused exactly like a wrong credential, so a response never confirms one.
  for (const key of [mediaKey, controlKey])
    for (const host of ["studio.example.test", "STUDIO.example.test.:443"])
      assert.deepEqual(await post(host, key), refused, `${host} ${key}`);
  assert.equal((await post("studio.example.test", token)).status, 200);
  assert.equal((await post("studio.example.test", "", `/mcp/${token}`)).status, 200);
  for (const key of [mediaKey, controlKey])
    assert.equal((await post("studio.studio.svc.cluster.local", key)).status, 200, key);
  assert.equal(f.requests.length, 0);
});

test("account MCP tokens map requests and jobs to the stable account identity", async (t) => {
  const token = "account-mcp-token-that-is-long-enough-for-the-fixture";
  const account = {
    userId: "stable-account-a",
    role: "user",
    authenticated: true,
    generationProfiles: [imageProfile.id],
    features: {},
  };
  const f = await fixture(t, {
    enabled: false,
    accountMode: true,
    authenticateAccountToken: (value) => (value === token ? account : null),
  });
  const client = await f.client("", token);
  const result = await generate(client);
  const id = jobId(result);
  assert.equal(
    f.requests.find((request) => request.path === "/generate")?.authorization,
    `Bearer ${token}`,
  );
  assert.equal(ownership(f.dataDir).jobOwner(id), "stable-account-a");
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=account-result.png" }],
  });
  const preview = await call(client, "result", { job_id: id });
  assert.equal(links(preview).length, 1);
  assert.equal(previews(preview).length, 1);
  const rejected = await fetch(`${f.base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${mediaKey}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  });
  assert.equal(rejected.status, 401);
});

test("account mode trusts the gateway key only for linked forwarded users and keeps the control scope", async (t) => {
  const linked = {
    userId: "stable-account-gateway",
    role: "user",
    authenticated: true,
    generationProfiles: [imageProfile.id],
    features: {},
  };
  const noted = [];
  const emails = [];
  const f = await fixture(t, {
    accountMode: true,
    environment: adminEnvironment,
    authenticateGatewayIdentity: (user, email) => {
      emails.push([user, email]);
      return user === "librechat-linked" ? linked : null;
    },
    noteGatewayIdentity: (user) => noted.push(user),
  });
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const headers = (user) => ({
    authorization: `Bearer ${mediaKey}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(user ? { "x-ai-user-id": user } : {}),
  });
  // The gateway's own probes name no user: they connect, and nobody is noted as waiting for a link.
  assert.equal(
    (await fetch(`${f.base}/mcp`, { method: "POST", headers: headers(""), body })).status,
    200,
  );
  assert.deepEqual(noted, []);
  assert.equal(
    (
      await fetch(`${f.base}/mcp`, {
        method: "POST",
        headers: { ...headers("librechat-unlinked"), "x-ai-user-email": "unlinked@example.test" },
        body,
      })
    ).status,
    200,
  );
  assert.deepEqual(noted, ["librechat-unlinked"]);
  assert.deepEqual(emails, [["librechat-unlinked", "unlinked@example.test"]]);
  assert.equal(
    (
      await fetch(`${f.base}/mcp`, {
        method: "POST",
        headers: { ...headers("librechat-unlinked"), "x-ai-user-email": "x".repeat(257) },
        body,
      })
    ).status,
    400,
  );

  // An unlinked chat user sees the tools, but every call only explains the missing link.
  const unlinked = await f.client("librechat-unlinked");
  assert.ok((await unlinked.listTools()).tools.some((tool) => tool.name === "generate"));
  const refused = await unlinked.callTool({
    name: "generate",
    arguments: { prompts: ["a lighthouse"] },
  });
  assert.equal(refused.isError, true);
  assert.match(
    refused.content[0].text,
    /isn't linked to a Studio account yet\. Ask an administrator to link it in Settings › Users\./,
  );
  assert.equal(f.requests.length, 0);

  // Nor can a request without a user do anything once connected.
  const anonymous = await f.client("");
  const unnamed = await anonymous.callTool({
    name: "generate",
    arguments: { prompts: ["a lighthouse"] },
  });
  assert.equal(unnamed.isError, true);
  assert.match(unnamed.content[0].text, /must forward its user identity/);
  assert.equal(f.requests.length, 0);

  const client = await f.client("librechat-linked");
  const id = jobId(await generate(client));
  const submission = f.requests.find((request) => request.path === "/generate");
  // MCP calls Studio as the linked account with Studio's own credential, never the gateway key.
  assert.equal(submission.authorization, undefined);
  assert.equal(submission.account, linked.userId);
  assert.equal(ownership(f.dataDir).jobOwner(id), linked.userId);

  const control = await f.client("administrator", controlKey);
  assert.deepEqual((await control.listTools()).tools.map((tool) => tool.name).sort(), [
    "apply",
    "gpu_status",
    "mode",
    "operation",
    "preview",
    "restart",
    "workloads",
  ]);
});

test("account signed result links survive restart without persisting bearer tokens and recheck output availability", async (t) => {
  const token = "account-mcp-token-for-restart-fixture";
  const account = {
    userId: "stable-account-restart",
    role: "user",
    authenticated: true,
    generationProfiles: [imageProfile.id],
    features: {},
  };
  const first = await fixture(t, {
    enabled: false,
    accountMode: true,
    authenticateAccountToken: (value) => (value === token ? account : null),
  });
  const client = await first.client("", token);
  const id = jobId(await generate(client));
  Object.assign(first.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=restart-result.png" }],
  });
  const result = await call(client, "result", { job_id: id });
  const [link] = files(result);
  assert.ok(link);

  let available = true;
  const file = path.join(first.dataDir, "signed.png");
  fs.writeFileSync(file, png);
  const restarted = await fixture(t, {
    dataDir: first.dataDir,
    enabled: false,
    accountMode: true,
    resolveSignedResult: async (owner, jobId, index) =>
      available && owner === account.userId && jobId === id && index === 0
        ? { file, mime: "image/png" }
        : null,
  });
  const response = await fetch(localLink(restarted, link));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  // The file streams, answering a player's byte ranges.
  const part = await fetch(localLink(restarted, link), { headers: { range: "bytes=0-3" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 0-3/${png.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), png.subarray(0, 4));
  available = false;
  assert.equal((await fetch(localLink(restarted, link))).status, 404);
});

function data(result) {
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  if (result.structuredContent) return result.structuredContent;
  for (const item of result.content || [])
    if (item.type === "text") {
      try {
        return JSON.parse(item.text);
      } catch {
        /* Result text can include a download link. */
      }
    }
  return result;
}
async function call(client, name, args = {}) {
  return client.callTool({ name, arguments: args });
}
async function failure(client, name, args = {}) {
  let result;
  try {
    result = await call(client, name, args);
  } catch (error) {
    assert.ok(error instanceof Error);
    return;
  }
  assert.equal(result.isError, true, `Expected ${name} to refuse the request`);
}
async function generate(client, args = {}) {
  await call(client, "models", { profile_id: args.profile_id || imageProfile.id });
  return data(
    await call(client, "generate", {
      profile_id: imageProfile.id,
      prompts: ["A landscape"],
      count: 1,
      ...args,
    }),
  );
}
/** The prompting guide a Generate reply attaches the first time, if any. */
const guideOf = (result) =>
  /apply it to later prompts: ([\s\S]+)$/.exec(
    (result.content || []).find((item) => item.text?.startsWith("Prompting guide for"))?.text || "",
  )?.[1];
/** Review's records: one JSON line per reviewed result after its brief. */
const reviewed = (result) =>
  texts(result)
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
function jobId(result) {
  assert.ok(result.jobs?.length);
  return result.jobs[0].job_id;
}
const texts = (result) =>
  (result.content || [])
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
/** Original output links: the target of each linked preview image, or a View Video link. */
function links(result) {
  return [...texts(result).matchAll(/(?:\)\]|\[View Video\])\((https?:\/\/[^)]+)\)/g)].map(
    (match) => match[1],
  );
}
function previews(result) {
  return [...texts(result).matchAll(/\[!\[[^\]]*\]\((https?:\/\/[^)]+)\)\]/g)].map(
    (match) => match[1],
  );
}
/** The original files behind a reply's image previews (the images themselves link to Studio's page). */
function files(result) {
  return previews(result).map((preview) => preview.replace(/\.jpg$/, ""));
}
/** Runs a change once the fixture reaches a state, such as every job of a submission existing. */
const once = (ready, change) => {
  const timer = setInterval(() => {
    if (ready()) {
      clearInterval(timer);
      change();
    }
  }, 10);
};
function localLink(f, publicLink) {
  const url = new URL(publicLink);
  assert.equal(url.origin, "https://studio.example.test");
  assert.match(url.pathname, /^\/mcp\/results\//);
  return f.base + url.pathname;
}
/** The saved comparison a comparison link opens. */
function comparisonOf(f, link) {
  return ownership(f.dataDir).link(localLink(f, link).split("/").at(-1))?.comparison;
}
/** The gallery item an item link serves. */
function itemOf(f, link) {
  return ownership(f.dataDir).link(localLink(f, link).split("/").at(-1))?.item;
}
/** Where a result link's public page offers to open it in Studio. */
async function studioLink(f, link) {
  const page = await fetch(localLink(f, link));
  assert.equal(page.status, 200);
  const [, href] = /<a href="([^"]+)">Open in Studio<\/a>/.exec(await page.text());
  return href.replaceAll("&amp;", "&");
}

const adminEnvironment = { STUDIO_CONTROL_MCP_API_KEY: controlKey };

test("tool lists, schemas and instructions are identical for every caller and call, so prompt prefixes cache", async (t) => {
  const f = await fixture(t);
  const snapshot = async (client) =>
    JSON.stringify([client.getInstructions(), (await client.listTools()).tools]);
  const first = await snapshot(await f.client("alice"));
  await call(await f.client("alice"), "generate", { kind: "image", prompts: ["An egg"], count: 1 });
  await f.profiles([structuredClone(videoProfile)]);
  for (const user of ["alice", "bob", ""])
    assert.equal(await snapshot(await f.client(user)), first, user || "native");
  assert.doesNotMatch(
    first,
    /\d{4}-\d{2}-\d{2}|fixture-(?:image|video)|Fixture/,
    "no dates or catalogue entries in the prefix",
  );
});

test("native MCP is absent without credentials and refuses missing or incorrect authentication", async (t) => {
  const disabled = await fixture(t, { enabled: false });
  assert.equal(
    (
      await fetch(`${disabled.base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
    ).status,
    404,
  );
  const f = await fixture(t);
  for (const authorization of ["", "Bearer invalid-fixture-key"]) {
    const response = await fetch(`${f.base}/mcp`, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.ok([401, 403].includes(response.status));
  }
  assert.equal(f.requests.length, 0);
});

test("media and administrator credentials discover only their own friendly tools and cannot cross scopes", async (t) => {
  const f = await fixture(t, { environment: adminEnvironment });
  const media = await f.client();
  const tools = (await media.listTools()).tools;
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "cancel",
    "cards",
    "create_characters",
    "dream",
    "gallery",
    "generate",
    "handover",
    "models",
    "preferences",
    "presets",
    "project",
    "queue",
    "result",
    "reuse",
    "review",
    "search",
    "status",
    "taste",
    "upload",
    "upload_link",
    "variants",
  ]);
  // Hosts that show MCP titles name each call in plain words.
  assert.deepEqual(Object.fromEntries(tools.map((tool) => [tool.name, tool.title])), {
    cancel: "cancel",
    cards: "manage cards",
    create_characters: "create characters",
    dream: "dream",
    gallery: "manage gallery",
    generate: "generate",
    handover: "copy chat summary",
    models: "find models",
    preferences: "preferences",
    presets: "manage presets",
    project: "project",
    queue: "manage queue",
    result: "show result",
    reuse: "reuse result",
    review: "review image",
    search: "search gallery",
    status: "check status",
    taste: "taste & lora ratings",
    upload: "upload reference",
    upload_link: "upload link",
    variants: "offer variants",
  });
  await failure(media, "gpu_status");
  const admin = await f.client("administrator", controlKey);
  assert.deepEqual((await admin.listTools()).tools.map((tool) => tool.name).sort(), [
    "apply",
    "gpu_status",
    "mode",
    "operation",
    "preview",
    "restart",
    "workloads",
  ]);
  // Each scope gets only its own rules: media sessions carry no GPU guidance and control sessions no media workflow.
  // Studio owns the chat rules, so clients need no prompt prefix: tool use, following the user and short replies.
  assert.match(
    media.getInstructions(),
    /prompting guide decides length, format, and wording conventions/,
  );
  assert.match(media.getInstructions(), /Reply briefly as each result says/);
  assert.match(media.getInstructions(), /Studio runs the submitted prompts as written/);
  assert.match(media.getInstructions(), /profile_ids.*generate.*variants/);
  // A chat keeps the user's own description.
  assert.match(media.getInstructions(), /Translate figurative visual shorthand/);
  assert.match(
    media.getInstructions(),
    /If the person asks for realistic imperfections, use the requested traits/,
  );
  assert.match(
    media.getInstructions(),
    /including any supplied age and ethnicity.*Do not infer age or ethnicity from appearance/,
  );
  // Slow jobs hand back at once; Result runs only on the user's request.
  assert.match(
    media.getInstructions(),
    /Queue requested work in batches, then share links and stop/,
  );
  assert.match(media.getInstructions(), /if a tool is missing or fails, say so/);
  assert.match(tools.find((tool) => tool.name === "result").description, /only when the user asks/);
  // Reuse names one result by its ref or job id; "all" belongs to Result alone, and a link id is only a fallback.
  const reuse = tools.find((tool) => tool.name === "reuse");
  assert.match(reuse.description, /^Follow up on one finished result by ref/);
  assert.equal(
    reuse.inputSchema.properties.job_id.description,
    "Number (#12), option (B), job ID or upload: for upscale. Never all.",
  );
  assert.deepEqual(reuse.inputSchema.properties.mode.enum, [
    "again",
    "animate",
    "compare",
    "extend",
    "reference",
    "upscale",
  ]);
  // Schemas state the per-call limit their descriptions give.
  const generateSchema = tools.find((tool) => tool.name === "generate").inputSchema.properties;
  assert.equal(generateSchema.count.maximum, 500);
  assert.equal(generateSchema.prompts.anyOf[0].maxItems, 500);
  assert.match(generateSchema.title.description, /Title Case/);
  assert.match(generateSchema.title.description, /Keep the user's name/);
  assert.match(generateSchema.prompts.description, /"N sets of K" uses N prompts and count K/);
  assert.match(generateSchema.loras.description, /Only when asked or clearly wanted/);
  assert.match(
    media.getInstructions(),
    /search with uploads: true, kind: image, and the exact filename if known\. Omit query.*reference_asset_ids.*upload_link.*wait for their upload/,
  );
  assert.doesNotMatch(media.getInstructions(), /GPU|\bapply\b/);
  assert.match(admin.getInstructions(), /get approval before apply/);
  assert.doesNotMatch(admin.getInstructions(), /\bgenerate\b|\bresult\b/);
  // Chat hosts resend every schema and the instructions on each model step; keep them within a small budget.
  // Grok and other cloud profiles run only when the user asks for them.
  assert.match(
    tools.find((tool) => tool.name === "generate").description,
    /Cloud profiles only if asked\./,
  );
  assert.doesNotMatch(
    JSON.stringify(tools) + media.getInstructions(),
    /Grok/,
    "every caller gets the same text, so none names Grok: an account may have no cloud profile",
  );
  // Clients cache the tool list and instructions for a whole session, so neither names a live profile.
  assert.doesNotMatch(
    JSON.stringify(tools) + media.getInstructions(),
    new RegExp(`${imageProfile.id}|${imageProfile.label}|${videoProfile.id}`),
  );
  // Review adds one read-only image tool and the requested-review rule; ordinary results remain text-only.
  assert.ok(
    // Include shared writing, attachment and batch instructions in what clients cache.
    JSON.stringify(tools).length + media.getInstructions().length < 27150,
    `media tool schemas and instructions exceed their context budget: ${JSON.stringify(tools).length + media.getInstructions().length}`,
  );
  await failure(admin, "generate", { profile_id: imageProfile.id, prompts: ["A landscape"] });
  assert.equal(f.submitted.length, 0);
  const status = data(await call(admin, "gpu_status"));
  assert.deepEqual(status.pools, [{ id: "gpu", capacity: 2, used: 2 }]);
  const { signature } = data(await call(admin, "preview", { workloads: [] }));
  await failure(admin, "apply", { workloads: [], signature });
  assert.deepEqual(f.kube.log, []);
  const operation = data(await call(admin, "apply", { workloads: [], signature, confirmed: true }));
  assert.equal(operation.requestedBy, "control-mcp");
  await f.runtime.settled;
  assert.equal(data(await call(admin, "operation", { job_id: operation.id })).status, "completed");
  assert.deepEqual(
    f.kube.log.filter((entry) => entry.startsWith("scale")),
    ["scale gpu/comfyui-image 0", "scale gpu/radiance-mxfp4 0"],
  );
});

test("control Mode previews preset placements and Restart restarts only a running workload as it is", async (t) => {
  const control = fixtureRuntime(["radiance-mxfp4"]);
  const f = await fixture(t, { environment: adminEnvironment, control });
  const admin = await f.client("administrator", controlKey);
  const tools = (await admin.listTools()).tools;
  assert.equal(tools.find((tool) => tool.name === "restart").annotations.destructiveHint, true);
  assert.equal(tools.find((tool) => tool.name === "mode").annotations.readOnlyHint, true);
  const mode = async (args) => data(await call(admin, "mode", args));
  // Modes only preview; applying stays a separate, approved Apply.
  assert.deepEqual((await mode({ mode: "image_video" })).target, [
    "radiance-mxfp4",
    "comfyui-video",
  ]);
  const video = await mode({ mode: "video" });
  assert.deepEqual(video.target, ["comfyui-video-tp2"]);
  assert.deepEqual(video.stop, ["radiance-mxfp4"]);
  assert.deepEqual(
    (await mode({ mode: "image_text" })).target,
    ["radiance-mxfp4"],
    "keeps the running workload serving text",
  );
  const flashnext = control.kube.deployments.get("gpu/radiance-flashnext");
  const mxfp4 = control.kube.deployments.get("gpu/radiance-mxfp4");
  [flashnext.replicas, mxfp4.replicas, mxfp4.pods] = [1, 0, []];
  control.kube.tick();
  assert.deepEqual((await mode({ mode: "image_text" })).target, ["radiance-flashnext"]);
  assert.deepEqual(control.kube.log, []);
  const restart = data(await call(admin, "restart", { workload: "radiance-flashnext" }));
  assert.equal(restart.type, "restart");
  await control.runtime.settled;
  assert.deepEqual(control.kube.log, [
    "scale gpu/radiance-flashnext 0",
    "gone gpu/radiance-flashnext",
    "scale gpu/radiance-flashnext 1",
  ]);
  const stopped = await call(admin, "restart", { workload: "comfyui-image" });
  assert.equal(stopped.isError, true);
  assert.match(stopped.content[0].text, /comfyui-image is not running/);
});

test("Mode maps its presets onto pooled workloads by what they run", () => {
  const media = (id, gpus, capabilities) => ({
    id,
    kind: "image",
    pool: "gpu",
    gpus,
    capabilities,
  });
  const configured = [
    media("primary", 1, ["image", "video", "upscale"]),
    media("secondary", 1, ["image", "video", "upscale"]),
    { id: "tp2", kind: "video", pool: "gpu", gpus: 2 },
    media("radiance", 2, ["image", "text", "video"]),
  ];
  const phases = (...running) =>
    configured.map(({ id, pool }) => ({
      id,
      pool,
      phase: running.includes(id) ? "running" : "stopped",
    }));
  assert.deepEqual(presetPlacement("image_video", configured, phases()), ["secondary", "primary"]);
  assert.deepEqual(presetPlacement("image_text", configured, phases("secondary")), ["radiance"]);
  // A running workload is kept where it fits, so the switch stops and starts less.
  assert.deepEqual(presetPlacement("video", configured, phases("radiance")), ["radiance"]);
  assert.deepEqual(presetPlacement("video", configured, phases("primary")), ["tp2"]);
  assert.throws(
    () => presetPlacement("image_video", configured.slice(0, 1), phases()),
    /No other 1-GPU workload that runs images/,
  );
  assert.throws(
    () => presetPlacement("image_text", configured.slice(0, 3), phases()),
    /No workload that runs images and text/,
  );
});

test("MCP Models reads only the caller's template catalogue", async (t) => {
  const f = await fixture(t);
  const catalogue = {
    ok: true,
    available: true,
    defaultPreset: "enhance",
    presets: [{ id: "enhance", label: "Enhance" }],
    themes: [{ id: "candid", label: "Candid Continuation" }],
    modifiers: [{ id: "lighting", label: "Lighting" }],
    changes: [{ id: "relight", label: "Relight", group: "Lighting & Weather", actions: ["edit"] }],
  };
  f.app.get("/api/assistant", (req, res) => {
    assert.deepEqual({ ...req.query }, { templates: "1" });
    return res.json(catalogue);
  });
  const client = await f.client();
  const before = f.requests.length;
  assert.deepEqual(data(await call(client, "models", { templates: true })), catalogue);
  assert.deepEqual(
    f.requests.slice(before).map(({ path }) => path),
    ["/assistant"],
  );
});

test("Models uses only this studio, filters readiness and kind, and returns detailed capabilities on request", async (t) => {
  const f = await fixture(t);
  const client = await f.client("previously-unknown-user");
  const compact = data(await call(client, "models", { kind: "image" }));
  // A profile that isn't ready lists apart, with why, so the chat never offers it as ready.
  assert.deepEqual(compact, {
    image: [`${imageProfile.id} — ${imageProfile.label}`],
    needs_setup: { "not-ready": "Its files or nodes aren't ready." },
  });
  const detail = data(await call(client, "models", { profile_id: imageProfile.id }));
  // Several models answer in one call, each as profile_id alone would.
  assert.deepEqual(
    data(
      await call(client, "models", { profile_ids: [imageProfile.id, videoProfile.id] }),
    ).profiles.map((profile) => profile.id),
    [imageProfile.id, videoProfile.id],
  );
  // The reference count comes from the profile's graph, not its hand-written text.
  assert.equal(detail.references.max, (imageProfile.mediaInputs || []).length);
  // Only adjustable controls are advertised; raw capability and constraint tables are not.
  assert.equal(detail.capabilities, undefined);
  assert.equal(detail.constraints, undefined);
  assert.deepEqual(detail.controls.cfg, { min: 0, max: 20, default: 0 });
  assert.deepEqual(detail.controls.sampler.options, ["euler", "dpmpp_2m"]);
  assert.equal(detail.controls.scheduler, undefined, "a single scheduler is fixed");
  assert.equal(detail.defaults.count, 1);
  assert.equal(detail.controls.count.default, 1);
  assert.equal(detail.prompting, undefined);
  await failure(client, "models", { profile_id: "another-studio-profile" });
  // A guessed id or a label finds the profile; a miss names the closest profiles in one reply.
  assert.equal(
    data(await call(client, "models", { profile_id: "Fixture Image" })).id,
    imageProfile.id,
  );
  assert.equal(
    data(await call(client, "models", { profile_id: "fixture_IMAGE" })).id,
    imageProfile.id,
  );
  // Model words with a speed word find a profile; a model word that names nothing is a miss.
  assert.equal(
    data(await call(client, "models", { profile_id: "fixture-turbo-image" })).id,
    imageProfile.id,
  );
  const missed = await call(client, "models", { profile_id: "fixture-sdxl-image" });
  assert.equal(missed.isError, true);
  assert.equal(
    missed.content[0].text,
    `No ready profile matches fixture-sdxl-image. Ready profiles for it: ${imageProfile.id} (${imageProfile.label}), ${videoProfile.id} (${videoProfile.label}).`,
  );
});

test("Models and Generate follow the run's backend: its sizes, reference limit and LoRA backend", async (t) => {
  const f = await fixture(t);
  const slots = (count) => Array.from({ length: count }, (_, i) => ({ id: `reference-${i + 1}` }));
  const comfy = {
    ...imageProfile,
    id: "custom:qwen",
    label: "Qwen · Fast",
    backend: "comfyui",
    maxLoras: 8,
    defaults: { ...imageProfile.defaults, width: 1008, height: 1344 },
    aspectPresets: [{ label: "16:9", w: 2048, h: 1152 }],
    constraints: { ...imageProfile.constraints, width: { max: 16384 }, height: { max: 16384 } },
    mediaInputs: slots(10),
  };
  const radiance = {
    ...comfy,
    backend: "radiance",
    maxLoras: 4,
    aspectPresets: [{ label: "16:9", w: 1344, h: 768 }],
    constraints: {
      ...comfy.constraints,
      width: { max: 1344, step: 32 },
      height: { max: 1344, step: 32 },
    },
    mediaInputs: slots(4),
  };
  const combined = {
    ...radiance,
    backendOptions: [
      { id: "comfyui", label: "ComfyUI", references: 10, ready: false, profile: comfy },
      { id: "radiance", label: "Radiance", references: 4, ready: true, profile: radiance },
    ],
  };
  await f.profiles([combined]);
  const client = await f.client();
  assert.deepEqual(data(await call(client, "models", { kind: "image" })).image, [
    "custom:qwen — Qwen · Fast",
  ]);
  const detail = data(await call(client, "models", { profile_id: "custom:qwen" }));
  assert.equal(detail.backend, "radiance");
  assert.equal(detail.lora_backend, "ComfyUI (not ready)");
  assert.deepEqual(detail.references.by_backend, { ComfyUI: 10, Radiance: 4 });
  assert.deepEqual(detail.controls.aspect.options, { "16:9": "1344×768" });
  assert.equal(detail.defaults.size, "1008×1344");
  // Five references are past Radiance's four slots: refused, naming the limit.
  const uploaded = [];
  for (let index = 0; index < 5; index++)
    uploaded.push(
      data(await call(client, "upload", { content_base64: png.toString("base64") })).asset.id,
    );
  const many = await call(client, "generate", {
    profile_id: "custom:qwen",
    prompts: ["A fox"],
    reference_asset_ids: uploaded,
  });
  assert.equal(many.isError, true);
  assert.match(texts(many), /Qwen · Fast on Radiance takes at most 4 references; pass 4 or fewer/);
  // A LoRA run leaves Radiance for ComfyUI, at ComfyUI's own preset, and says so.
  const lora = await call(client, "generate", {
    profile_id: "custom:qwen",
    prompts: ["A fox"],
    aspect: "16:9",
    loras: [{ name: "fixture-effect.safetensors" }],
  });
  assert.match(texts(lora), /Qwen · Fast runs on ComfyUI with LoRAs, which isn't ready/);
  assert.equal(f.submitted.at(-1).profileBackend, "comfyui");
  assert.deepEqual([f.submitted.at(-1).width, f.submitted.at(-1).height], [2048, 1152]);
});

test("Generate says a plain img2img reference sets the size", async (t) => {
  const f = await fixture(t);
  await f.profiles([{ ...structuredClone(imageProfile), family: "sdxl" }]);
  const client = await f.client();
  const asset = data(await call(client, "upload", { content_base64: png.toString("base64") })).asset
    .id;
  const reply = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A fox"],
    count: 1,
    reference_asset_ids: [asset],
  });
  assert.match(texts(reply), /Its reference sets the size, so it won't draw \d+×\d+\./);
  assert.doesNotMatch(
    texts(await call(client, "generate", { profile_id: imageProfile.id, prompts: ["A fox"] })),
    /reference sets the size/,
  );
});

test("Generate attaches a compact guide once per account unless it read the selected profile's whole guide, not its gist, discovery or another profile", async (t) => {
  const f = await fixture(t);
  await f.profiles([
    {
      ...structuredClone(imageProfile),
      prompting: {
        id: "fixture-guide",
        summary: "Subject first",
        rules: ["Describe the subject first"],
        pitfalls: ["Stacked adjectives blur"],
        example: "A lighthouse at dusk",
        sources: ["https://example.test/guide"],
      },
    },
    structuredClone(videoProfile),
  ]);
  const alice = await f.client("alice");
  const args = { profile_id: imageProfile.id, prompts: ["A landscape"], count: 1 };
  await call(alice, "models", { kind: "image" });
  await call(alice, "models", { profile_id: videoProfile.id });
  const reply = await call(alice, "generate", args);
  assert.equal(data(reply).status, "queued");
  assert.equal(
    guideOf(reply),
    "Subject first Describe the subject first",
    "an unread guide accompanies the submission as its essentials",
  );
  assert.equal(texts(reply).includes("example.test/guide"), false, "sources stay in Models");
  assert.equal(
    guideOf(await call(alice, "generate", args)),
    undefined,
    "the guide is shown once per account",
  );
  const bob = await f.client("bob");
  await call(bob, "models", { profile_id: imageProfile.id });
  assert.ok(guideOf(await call(bob, "generate", args)), "a gist from Models leaves the guide due");
  const dave = await f.client("dave");
  await call(dave, "models", { profile_id: imageProfile.id, full_guide: true });
  assert.equal(
    guideOf(await call(dave, "generate", args)),
    undefined,
    "a whole guide read through Models is not repeated",
  );
  assert.ok(
    guideOf(await call(await f.client("carol"), "generate", args)),
    "another account has not read it",
  );
  // Long chats lose an early guide to summaries, so it returns after eight generates or half an hour.
  for (let index = 0; index < 6; index++) await call(alice, "generate", args);
  assert.ok(
    guideOf(await call(alice, "generate", args)),
    "the guide returns after eight generates",
  );
  assert.equal(guideOf(await call(alice, "generate", args)), undefined);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 30 * 60_000);
  assert.ok(guideOf(await call(alice, "generate", args)), "the guide returns after half an hour");
  assert.equal(f.submitted.length, 14);
});

test("a sent guide outlasts a restart, so a rollout doesn't resend it", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-mcp-guides-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  assert.equal(createGuideLog({ dataDir }).due("chat-model"), true);
  assert.equal(createGuideLog({ dataDir }).due("chat-model"), false);
  assert.equal(createGuideLog({ dataDir }).due("another-chat-model"), true);
});

test("Models caches each owner's catalogue for the TTL instead of rescanning per call", async (t) => {
  const f = await fixture(t);
  const scans = () => f.requests.filter((request) => request.path === "/models").length;
  const alice = await f.client("alice");
  await call(alice, "models", { kind: "image" });
  await call(alice, "models", { kind: "video" });
  await call(alice, "models", { profile_id: imageProfile.id });
  assert.equal(scans(), 1, "one upstream scan serves repeated Models calls within the TTL");
  data(
    await call(alice, "generate", { profile_id: imageProfile.id, prompts: ["A tree"], count: 1 }),
  );
  assert.equal(scans(), 1, "Generate reuses the cached catalogue");
  const bob = await f.client("bob");
  assert.deepEqual(data(await call(bob, "models", { kind: "video" })), {
    video: [`${videoProfile.id} — ${videoProfile.label}`],
  });
  assert.equal(scans(), 2, "each owner has its own cache entry");
  await f.profiles([structuredClone(videoProfile)]);
  const rescans = scans();
  assert.deepEqual(
    data(await call(alice, "models", {})),
    { video: [`${videoProfile.id} — ${videoProfile.label}`] },
    "a studio rescan invalidates cached catalogues",
  );
  assert.equal(scans(), rescans + 1);
});

test("Status and Result wait 20 seconds at most, so a chat never blocks on a background-style wait", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  const refused = await call(client, "result", { job_id: id, wait_seconds: 1800 });
  assert.equal(refused.isError, true);
  assert.match(texts(refused), /wait_seconds: Too big: expected number to be <=20/);
  const pending = await call(client, "result", { job_id: id });
  assert.equal(data(pending).status, "running");
  assert.match(texts(pending), /do not poll/);
  // Work a paused queue holds says so in the queue's words.
  Object.assign(f.jobs.get(id), { status: "queued", reason: pausedReason });
  assert.match(
    texts(await call(client, "result", { job_id: id })),
    / is still queued \(Paused\)\./,
  );
  setTimeout(
    () =>
      Object.assign(f.jobs.get(id), {
        status: "done",
        outputs: [{ url: "/comfy/view?filename=later.png" }],
      }),
    25,
  );
  assert.equal(data(await call(client, "result", { job_id: id, wait_seconds: 5 })).status, "done");
  assert.equal(data(await call(client, "status", { job_id: id, wait_seconds: 20 })).status, "done");
});

test("shutting down ends inline waits, so the call replies with its links instead of being cut off", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  const started = performance.now();
  setTimeout(() => f.mcp.endWaits(), 300);
  const status = await call(client, "status", { job_id: id, wait_seconds: 20 });
  assert.equal(data(status).status, "running");
  assert.ok(performance.now() - started < 3000, "the wait ended with the shutdown");
});

test("Generate returns immediately with one saved-size image and passes explicit controls without polling", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const queued = await generate(client, {
    negative_prompt: "Blur",
    cfg: 0,
    sampler: "euler",
    scheduler: "simple",
    upscale_quality: "balanced",
    face_detail: true,
  });
  assert.equal(queued.status, "queued");
  assert.equal(queued.jobs.length, 1);
  assert.deepEqual(
    f.submitted.map((body) => ({
      kind: body.kind,
      profileId: body.profileId,
      count: body.count,
      width: body.width,
      height: body.height,
      steps: body.steps,
      cfg: body.cfg,
      negative: body.negative,
    })),
    [
      {
        kind: "image",
        profileId: imageProfile.id,
        count: 1,
        width: 768,
        height: 512,
        steps: 8,
        cfg: 0,
        negative: "Blur",
      },
    ],
  );
  assert.deepEqual(f.submitted[0].autoUpscale, { quality: "balanced", faceDetail: true });
  assert.equal(f.submitted[0].sampler, "euler");
  assert.equal(f.submitted[0].scheduler, "simple");
  // One status read asks for the job's end time; with no estimate there is no wait.
  assert.equal(f.requests.filter((request) => request.path.startsWith("/jobs/")).length, 1);
});

test("a full-body person turns face detail on only beside a requested upscale, and the reply says so", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const person = "Full body photo of a woman on a city street";
  // Without an upscale nothing changes: face detail never brings one.
  const plain = await call(client, "generate", { profile_id: imageProfile.id, prompts: [person] });
  assert.doesNotMatch(texts(plain), /Face detail/);
  assert.equal(f.submitted.at(-1).autoUpscale, null);
  // A requested upscale keeps its quality, with face detail added.
  const chosen = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: [person],
    upscale_quality: "high",
  });
  assert.match(texts(chosen), /Face detail on for the full-body person\. /);
  assert.match(
    (await client.listTools()).tools.find((item) => item.name === "generate").description,
    /upscale_quality only when the user asks to upscale or enlarge\./,
  );
  assert.deepEqual(f.submitted.at(-1).autoUpscale, { quality: "high", faceDetail: true });
  // An explicit false wins, and other prompts are unchanged.
  const off = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: [person],
    upscale_quality: "fast",
    face_detail: false,
  });
  assert.doesNotMatch(texts(off), /Face detail/);
  assert.deepEqual(f.submitted.at(-1).autoUpscale, { quality: "fast", faceDetail: false });
  const portrait = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["Close-up portrait of a woman"],
    upscale_quality: "fast",
  });
  assert.doesNotMatch(texts(portrait), /Face detail/);
  assert.deepEqual(f.submitted.at(-1).autoUpscale, { quality: "fast", faceDetail: false });
  // Radiance can use a separate upscaler without the generating model's Face Detail.
  const radiance = {
    ...imageProfile,
    id: "custom:radiance-person",
    backend: "radiance",
    backendOptions: [],
  };
  await f.profiles([radiance, videoProfile]);
  for (const face_detail of [undefined, true]) {
    const upscaled = await call(client, "generate", {
      profile_id: radiance.id,
      prompts: [person],
      upscale_quality: "fast",
      face_detail,
    });
    assert.equal(upscaled.isError, undefined, texts(upscaled));
    assert.doesNotMatch(texts(upscaled), /Face detail on for/);
    if (face_detail) assert.match(texts(upscaled), /Face Detail requires a ComfyUI image model/);
    assert.deepEqual(f.submitted.at(-1).autoUpscale, { quality: "fast", faceDetail: false });
  }
  // Video has no face detail.
  const video = await call(client, "generate", { profile_id: videoProfile.id, prompts: [person] });
  assert.doesNotMatch(texts(video), /Face detail/);
  assert.equal(f.submitted.at(-1).autoUpscale, null);
});

test("a prompt holding generation instructions is refused with the count to pass instead", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const refused = await call(client, "generate", {
    kind: "image",
    prompts: [
      "Generate five distinct amateur-snapshot variations of this scene: a woman reading in a café",
    ],
  });
  assert.equal(refused.isError, true);
  assert.match(
    texts(refused),
    /^prompts run verbatim, and this one holds instructions \("five distinct amateur-snapshot variations"\)\. Call generate again with count: 5 \(1–500 images per call\) and prompts set to just the plain prompt/,
  );
  assert.equal(f.submitted.length, 0);
  // A finished prompt that starts with a verb and a number runs as written.
  assert.equal(
    data(await call(client, "generate", { kind: "image", prompts: ["Create two cats on a sofa"] }))
      .status,
    "queued",
  );
  assert.equal(f.submitted.at(-1).prompt, "Create two cats on a sofa");
});

test("omitted counts queue one image or video job; a count is one image batch, or a job per video", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  for (const profile of [imageProfile, videoProfile]) {
    await call(client, "models", { profile_id: profile.id });
    const result = data(
      await call(client, "generate", { profile_id: profile.id, prompts: ["A landscape"] }),
    );
    assert.equal(result.jobs.length, 1);
    assert.deepEqual(
      f.submitted.slice(-1).map((body) => [body.kind, body.count]),
      [[profile.kind, 1]],
    );
    const pair = await generate(client, { profile_id: profile.id, count: 2 });
    const batched = profile.kind === "image";
    assert.equal(pair.jobs.length, batched ? 1 : 2);
    assert.deepEqual(
      f.submitted.slice(batched ? -1 : -2).map((body) => [body.kind, body.count]),
      batched
        ? [[profile.kind, 2]]
        : [
            [profile.kind, 1],
            [profile.kind, 1],
          ],
    );
  }
});

test("image variants queue as one batch from the seed and video keeps the actual video profile", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const variants = await generate(client, { count: 3, seed: 20 });
  assert.equal(variants.jobs.length, 1);
  assert.equal(variants.jobs[0].images, 3);
  assert.deepEqual(
    f.submitted.map((body) => [body.count, body.seed]),
    [[3, "20"]],
  );
  await generate(client, { profile_id: videoProfile.id });
  assert.equal(f.submitted.at(-1).kind, "video");
  assert.equal(f.submitted.at(-1).workflow, videoProfile.workflow);
});

test("Generate accepts prompts sent as one JSON string", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const result = await generate(client, { prompts: JSON.stringify(["A tree", "A flower"]) });
  assert.equal(result.jobs.length, 2);
  assert.deepEqual(
    f.submitted.map((body) => body.prompt),
    ["A tree", "A flower"],
  );
  // Broken JSON or repeated prompts are refused rather than run as one image or the same image twice.
  for (const [prompts, refusal] of [
    ['["A tree", "A flower"先后]', /isn't valid JSON/],
    [["A tree", "a tree."], /^prompts 1 and 2 have the same words/],
  ])
    assert.match(texts(await call(client, "generate", { kind: "image", prompts })), refusal);
  assert.equal(f.submitted.length, 2);
});

test("Generate admits another call and reports the account's unfinished chat images", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  // Studio's own work doesn't count, only this account's MCP images.
  const running = () =>
    f.queue({
      jobs: [...f.jobs.values(), { id: "composer-job", settings: { count: 4, kind: "image" } }].map(
        (job) => ({
          id: job.id,
          status: "running",
          input: { count: job.settings.count, kind: job.settings.kind },
        }),
      ),
      paused: { mine: false, all: false },
    });
  await generate(client, { prompts: ["A tree", "A flower"], count: 8 });
  await generate(client, { profile_id: videoProfile.id, prompts: ["Waves rolling in"] });
  running();
  await generate(client, { prompts: ["A pond"], count: 2 });
  running();
  const queued = f.submitted.length;
  assert.match(
    texts(await call(client, "generate", { kind: "image", prompts: ["A hill"] })),
    /18 other chat images are still unfinished in Studio\./,
  );
  assert.equal(f.submitted.length, queued + 1);
});

test("a call of several results is one titled set, each prompt titled by the chat or left to its prompt", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  await generate(client, {
    title: "Variety Test",
    titles: ["Fox Wizard"],
    prompts: ["A fox wizard", "An owl at night"],
    count: 2,
  });
  const sets = f.submitted.map((body) => body.resultSet);
  assert.deepEqual(
    sets.map(({ id: _id, ...set }) => set),
    [
      {
        title: "Variety Test",
        source: "studio-integration-fixture",
        index: 0,
        variation: "Fox Wizard",
      },
      { title: "Variety Test", source: "studio-integration-fixture", index: 1 },
    ],
  );
  assert.equal(sets[0].id, sets[1].id);
  // Automatic names describe the content, never a truncated request; a lone untitled result is no set.
  await generate(client, {
    request: "Generate images of a tiny owl in the snow please",
    prompts: ["A snowy owl", "Two owls"],
  });
  assert.equal(f.submitted.at(-1).resultSet.title, "Snowy Owl & Two Owls");
  assert.notEqual(f.submitted.at(-1).resultSet.id, sets[0].id);
  await generate(client, { prompts: ["A lone tree"], count: 1 });
  assert.equal(f.submitted.at(-1).resultSet, undefined);
  // A titled result is a set of one under its title, which names the result too.
  await generate(client, { title: "my favourite tree", prompts: ["A lone tree"], count: 1 });
  assert.equal(f.submitted.at(-1).resultSet.title, "my favourite tree");
  assert.equal(f.submitted.at(-1).resultSet.variation, "my favourite tree");
  // The chat's context stays on the results, and reuse carries it to a follow-up.
  const context = {
    character: { name: "Mara", description: "Red-haired ranger" },
    series: "Ranger Days",
  };
  const made = await generate(client, { context, prompts: ["Mara at camp"], count: 1 });
  assert.deepEqual(f.submitted.at(-1).resultSet.context, context);
  finish(f);
  await call(client, "reuse", { job_id: jobId(made), prompt: "Mara at dawn" });
  assert.deepEqual(f.submitted.at(-1).resultSet.context, context);
  assert.equal(f.submitted.at(-1).resultSet.title, "Mara at Dawn");
});

test("a chat's supplied set name survives later turns and client reconnects without renaming earlier sets", async (t) => {
  const f = await fixture(t);
  const first = await chat(t, f, "alice", "fox-chat");
  await generate(first, {
    title: "Moonlit Fox Studies",
    request: "Name it Moonlit Fox Studies.",
    prompts: ["A fox by a stream"],
  });
  const original = structuredClone(f.submitted.at(-1).resultSet);
  const reconnected = await chat(t, f, "alice", "fox-chat");
  await generate(reconnected, { prompts: ["A fox beneath a tree"] });
  assert.equal(f.submitted.at(-1).resultSet.title, "Moonlit Fox Studies");
  assert.equal(f.submitted.at(-1).resultSet.variation, undefined);
  assert.notEqual(f.submitted.at(-1).resultSet.id, original.id);
  await generate(reconnected, {
    title: "my chosen name",
    request: 'Call this "my chosen name".',
    prompts: ["A fox on a hill"],
  });
  assert.equal(f.submitted.at(-1).resultSet.title, "my chosen name");
  await generate(reconnected, { prompts: ["A fox near a cottage"] });
  assert.equal(f.submitted.at(-1).resultSet.title, "my chosen name");
  assert.deepEqual(f.submitted[0].resultSet, original);
  // A different conversation or account never inherits the name.
  await generate(await chat(t, f, "alice", "other-chat"), {
    prompts: ["A harbour scene"],
    count: 2,
  });
  assert.equal(f.submitted.at(-1).resultSet.title, "Harbour Scene");
  await generate(await chat(t, f, "bob", "fox-chat"), { prompts: ["A mountain lake"], count: 2 });
  assert.equal(f.submitted.at(-1).resultSet.title, "Mountain Lake");
});

test("numbered chat batch labels yield to subjects and only requested names carry to another set", async (t) => {
  const f = await fixture(t);
  const client = await chat(t, f, "alice", "variety-chat");
  const title = "Kromafine Variety Batch 2";
  await generate(client, {
    request: "Make a new variety batch with Kromafine.",
    title,
    titles: ["Dusk Tram Ride"],
    prompts: ["A tram crossing a foggy bridge at dusk"],
  });
  assert.equal(f.submitted.at(-1).resultSet.title, "Dusk Tram Ride");
  await generate(client, {
    request: 'Make two images. Name the second image "Test Set 7".',
    title,
    titles: [title, "Test Set 7"],
    prompts: ["A tram crossing a foggy bridge at dusk", "A piano on a beach"],
  });
  const [tram, piano] = f.submitted.slice(-2).map(({ resultSet }) => resultSet);
  assert.equal(tram.title, "Tram Crossing & Piano on a Beach");
  assert.equal(tram.variation, undefined);
  assert.equal(piano.id, tram.id);
  assert.equal(piano.variation, "Test Set 7");
  await generate(client, {
    request: "Give me an image of a lighthouse.",
    title: "Image 1",
    titles: ["Untitled"],
    prompts: ["A wide establishing shot of a lighthouse in rough seas"],
  });
  assert.equal(f.submitted.at(-1).resultSet.title, "Lighthouse in Rough Seas");
  assert.equal(f.submitted.at(-1).resultSet.variation, undefined);
  await generate(client, {
    request: "Render a snowy alley at dusk.",
    title: "Snowy Alley",
    prompts: ["A snowy alley at dusk"],
  });
  assert.equal(f.submitted.at(-1).resultSet.title, "Snowy Alley");
  await generate(client, { prompts: ["A boat on a lake"], count: 2 });
  assert.equal(f.submitted.at(-1).resultSet.title, "Boat on a Lake");

  await generate(client, {
    request: `Call the set "${title}".`,
    title,
    prompts: ["A lone tree"],
  });
  assert.equal(f.submitted.at(-1).resultSet.title, title);
  await generate(client, { prompts: ["A tree beside the road"] });
  assert.equal(f.submitted.at(-1).resultSet.title, title);
});

test("partial queue failures retain successful owned jobs without retrying the submission", async (t) => {
  const f = await fixture(t);
  f.failAfter(1);
  const client = await f.client();
  const result = await generate(client, { prompts: ["A tree", "A flower"] });
  assert.equal(result.status, "partially_queued");
  assert.equal(result.jobs.length, 1);
  assert.equal(f.submitted.length, 1);
  assert.equal(data(await call(client, "status", { job_id: jobId(result) })).status, "running");
});

test("forwarded identities and native token fallback cannot read, cancel or reuse each other's jobs", async (t) => {
  const f = await fixture(t);
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const native = await f.client("");
  const aliceJob = jobId(await generate(alice));
  const nativeJob = jobId(await generate(native));
  const before = f.requests.length;
  for (const [client, id] of [
    [bob, aliceJob],
    [native, aliceJob],
    [alice, nativeJob],
  ])
    for (const name of ["status", "cancel", "result", "reuse", "review"])
      await failure(client, name, { job_id: id });
  assert.equal(f.requests.length, before);
  await call(alice, "cancel", { job_id: aliceJob });
  assert.equal(f.jobs.get(aliceJob).status, "cancelled");
  assert.equal(data(await call(native, "status", { job_id: nativeJob })).status, "running");
});

test("ownership persists across route registration and is not stored as a forwarded user identifier", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-native-mcp-persist-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = await fixture(t, { dataDir: dir });
  const owner = "forwarded-private-owner-fixture";
  const id = jobId(await generate(await first.client(owner)));
  const second = await fixture(t, { dataDir: dir });
  second.jobs.set(id, first.jobs.get(id));
  assert.equal(
    data(await call(await second.client(owner), "status", { job_id: id })).status,
    "running",
  );
  await failure(await second.client("different-owner"), "status", { job_id: id });
  const files = fs
    .readdirSync(dir, { recursive: true })
    .filter((file) => fs.statSync(path.join(dir, file)).isFile());
  assert.ok(files.length);
  for (const file of files)
    assert.equal(fs.readFileSync(path.join(dir, file)).includes(Buffer.from(owner)), false);
});

test("uploaded references belong to their uploader and map to declared profile slots", async (t) => {
  const f = await fixture(t);
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const uploaded = data(
    await call(alice, "upload", {
      content_base64: png.toString("base64"),
      filename: "reference.png",
    }),
  );
  const assetId = uploaded.asset?.id || uploaded.id || uploaded.asset_id;
  assert.ok(assetId);
  await failure(bob, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    reference_asset_ids: [assetId],
  });
  assert.equal(f.submitted.length, 0);
  await generate(alice, {
    reference_asset_ids: [assetId],
    denoise: 0.4,
    loras: [{ name: "fixture-effect.safetensors", strength: 0.5 }],
  });
  assert.deepEqual(f.submitted[0].referenceAssets, [{ slot: "reference", assetId }]);
  assert.equal(f.submitted[0].denoise, 0.4);
  assert.deepEqual(f.submitted[0].loras, [
    { name: "fixture-effect.safetensors", strength: 0.5, enabled: true },
  ]);
});

test("cards updates a card named by name, keeping the fields and images left out that still exist", async (t) => {
  const f = await fixture(t);
  const client = await f.client("alice");
  f.characters.push({
    id: "chr-mara",
    name: "Mara",
    description: "red-haired ranger",
    job: "Scout",
    referenceIds: ["kept", "deleted"],
    references: [{ id: "kept" }],
  });
  const saved = [];
  f.app.put("/api/characters/:id", (req, res) => {
    saved.push([req.params.id, req.body]);
    res.json({ character: { id: req.params.id, ...req.body, references: [{ id: "kept" }] } });
  });
  // A character's story changes beside its looks; what isn't passed is kept.
  const args = {
    action: "update",
    kind: "characters",
    id: "mara",
    description: "ranger, cloak",
    backstory: "Raised on the coast",
  };
  assert.deepEqual(data(await call(client, "cards", args)).character, {
    id: "chr-mara",
    name: "Mara",
    description: "ranger, cloak",
    job: "Scout",
    backstory: "Raised on the coast",
    image_ids: ["kept"],
  });
  assert.deepEqual(saved, [
    [
      "chr-mara",
      {
        name: "Mara",
        description: "ranger, cloak",
        job: "Scout",
        backstory: "Raised on the coast",
        referenceIds: ["kept"],
      },
    ],
  ]);
  await failure(client, "cards", { ...args, id: "Ivo" });
  // list reads one card by name or id.
  assert.equal(
    data(await call(client, "cards", { action: "list", kind: "characters", id: "MARA" })).character
      .job,
    "Scout",
  );
  // A result's number names its image.
  const created = [];
  f.app.post("/api/characters", (req, res) => {
    created.push(req.body);
    res.json({ character: { id: "chr-new", ...req.body, references: [] } });
  });
  await generate(client, { prompts: ["Ivo by the fire"], count: 1 });
  finish(f);
  await call(client, "cards", {
    action: "create",
    kind: "characters",
    name: "Ivo",
    image_ids: ["#1"],
  });
  assert.equal(created.length, 1);
  assert.match(created[0].referenceIds[0], /\S/);
  assert.notEqual(created[0].referenceIds[0], "#1");
  const copy = { action: "create", kind: "characters", name: "Nora", image_ids: ["kept"] };
  await failure(await f.client("bob"), "cards", copy);
  await call(client, "cards", copy);
  assert.deepEqual(created[1].referenceIds, ["kept"]);
  const assets = { portrait: "kept" };
  const approved = data(await call(client, "cards", { ...args, views: assets }));
  assert.deepEqual(approved.character.views, assets);
  assert.deepEqual(saved.at(-1)[1].views, assets);
  f.app.patch("/api/characters/:id", (req, res) =>
    res.json({ character: { ...f.characters[0], rating: req.body.rating } }),
  );
  const rate = (rating) =>
    call(client, "cards", { action: "set_rating", kind: "characters", id: "Mara", rating });
  assert.equal(data(await rate("liked")).character.rating, "liked");
  assert.equal(data(await rate(null)).character.rating, null);
  f.app.delete("/api/characters/:id", (req, res) => {
    assert.equal(req.params.id, "chr-mara");
    res.json({ ok: true });
  });
  const remove = { action: "delete", kind: "characters" };
  await failure(client, "cards", remove);
  assert.deepEqual(data(await call(client, "cards", { ...remove, id: "chr-mara" })), {
    deleted: "Mara",
  });
});

test("cards reviews owned Library Inbox suggestions with their exact sources", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    enabled: false,
    authenticateAccountToken: (value) =>
      value === userToken ? plainAccount : value === adminToken ? adminAccount : null,
  });
  const source = { id: "source-4", thumbnailUrl: "/thumbnail" };
  const suggestion = {
    id: "outfit-suggestion",
    kind: "outfits",
    name: "Workshop Coat",
    description: "Grey canvas coat.",
    provenance: "inferred",
  };
  const owns = (req, res, next) =>
    req.headers.authorization === `Bearer ${userToken}`
      ? next()
      : res.status(404).json({ error: "That suggestion is no longer available." });
  f.app.get("/api/card-inbox", owns, (_req, res) =>
    res.json({ suggestions: [{ ...suggestion, source }] }),
  );
  const actions = [];
  f.app.post("/api/card-inbox/:id/:review", owns, (req, res) => {
    actions.push([req.params.id, req.params.review, req.body]);
    res.json({ ok: true });
  });
  const mine = await f.client("", userToken);
  const other = await f.client("", adminToken);
  const inbox = { action: "inbox" };
  const [listed] = data(await call(mine, "cards", inbox)).suggestions;
  assert.deepEqual(listed, { ...suggestion, source_id: source.id, source: listed.source });
  assert.equal(itemOf(f, listed.source), source.id);
  assert.deepEqual(data(await call(mine, "cards", { ...inbox, kind: "scenes" })).suggestions, []);
  const selected = { id: suggestion.id, source_id: source.id };
  await failure(other, "cards", { ...selected, action: "accept" });
  await failure(mine, "cards", { id: suggestion.id, action: "dismiss" });
  assert.equal(data(await call(mine, "cards", { ...selected, action: "dismiss" })).ok, true);
  assert.equal(
    data(await call(mine, "cards", { ...selected, action: "accept", name: "Canvas Coat" })).ok,
    true,
  );
  assert.deepEqual(actions, [
    [suggestion.id, "dismiss", { sourceId: source.id }],
    [suggestion.id, "accept", { sourceId: source.id, name: "Canvas Coat" }],
  ]);
});

test("cards improves a typed description, then saves a new card with lettered reference candidates the chat picks from", async (t) => {
  const f = await fixture(t);
  const client = await chat(t, f, "alice", "mara-chat", "mara-turn");
  const improved = [];
  f.app.post("/api/assistant/cards/improve", (req, res) => {
    improved.push(req.body);
    res.json({ ok: true, description: "red-haired woman in her thirties, freckles" });
  });
  const draft = { kind: "characters", name: "Mara", description: "red hair, freckles" };
  assert.deepEqual(data(await call(client, "cards", { action: "improve", ...draft })), {
    description: "red-haired woman in her thirties, freckles",
  });
  assert.deepEqual(improved, [
    { kind: "characters", name: "Mara", description: "red hair, freckles" },
  ]);
  // Like Studio's: the card saved waiting on a comparison of candidates, each numbered as it queues.
  const made = [];
  const votes = [];
  f.app.post("/api/characters/references", (req, res) => {
    made.push(req.body);
    const variants = [0, 1, 2, 3].map((index) => {
      const id = `candidate-${index}`;
      const job = { id, owner: f.owner(req), status: "running", kind: "image", outputs: [] };
      job.settings = { prompt: "Full-body reference photo", profileId: req.body.profileId };
      f.jobs.set(id, job);
      return {
        jobId: id,
        label: `Seed ${index}`,
        item: { jobId: id, index: 0, number: f.numbered(job) },
      };
    });
    res.status(201).json({
      ok: true,
      character: {
        id: "chr-mara",
        ...req.body,
        references: [],
        ...(req.body.view
          ? { viewCandidates: { [req.body.view]: "mara-candidates" } }
          : { candidates: "mara-candidates" }),
      },
      comparison: { id: "mara-candidates", variants },
      profile: req.body.view
        ? { id: "different-profile", label: "Compatible Reference Model" }
        : { id: imageProfile.id, label: imageProfile.label },
    });
  });
  f.app.put("/api/comparisons/:id/vote", (req, res) => {
    votes.push([req.params.id, req.body]);
    res.json({ vote: req.body.jobId, variants: [{ jobId: req.body.jobId, label: "Seed 2" }] });
  });
  const reply = await call(client, "cards", {
    action: "references",
    kind: "characters",
    name: "Mara",
    description: "red-haired woman in her thirties",
  });
  assert.notEqual(reply.isError, true, texts(reply));
  assert.deepEqual(made, [
    {
      name: "Mara",
      description: "red-haired woman in her thirties",
      referenceIds: [],
      profileId: imageProfile.id,
      chat: { conversationId: "mara-chat" },
    },
  ]);
  const { candidates } = data(reply).character;
  assert.equal(comparisonOf(f, candidates), "mara-candidates");
  assert.ok(texts(reply).includes(`[Compare Side by Side](${candidates})`));
  assert.match(texts(reply), /\[A\]\([^)]+\) #1\n\[B\]\([^)]+\) #2/);
  // The user's letter picks a candidate, which Studio adds to the card's images.
  data(await call(client, "variants", { pick: "C" }));
  assert.deepEqual(votes, [["mara-candidates", { jobId: "candidate-2", by: "chat" }]]);
  const portrait = await call(client, "cards", {
    action: "references",
    kind: "characters",
    name: "Mara",
    description: "red-haired woman in her thirties",
    view: "portrait",
  });
  assert.equal(made.at(-1).view, "portrait");
  assert.equal(data(portrait).character.view_candidates.portrait, candidates);
  assert.equal(data(portrait).profile_id, "different-profile");
  assert.match(
    texts(portrait),
    /on Compatible Reference Model[.] .*variants pick approves that view/,
  );
});

test("create_characters saves each card with its story and queues its portrait, refusing a name in use before queueing", async (t) => {
  const f = await fixture(t);
  const client = await f.client("alice");
  const created = [];
  f.app.post("/api/characters", (req, res) => {
    created.push(req.body);
    res.json({ character: { id: `chr-${created.length}`, ...req.body, references: [] } });
  });
  const reply = await call(client, "create_characters", {
    characters: [
      {
        name: "Mara",
        description: "Red-haired ranger",
        portrait: "Portrait of a red-haired ranger",
        age: 31,
        job: "Scout",
        likes: "Rain",
      },
      { name: "Ivo", description: "Tall smith", portrait: "Portrait of a tall smith" },
    ],
    sheets: true,
  });
  assert.notEqual(reply.isError, true, texts(reply));
  assert.deepEqual(
    f.submitted.map((body) => [body.prompt, body.resultSet.variation]),
    [
      ["Portrait of a red-haired ranger", "Mara"],
      ["Portrait of a tall smith", "Ivo"],
    ],
  );
  const jobs = data(reply).jobs.map((job) => job.job_id);
  assert.deepEqual(created, [
    {
      name: "Mara",
      description: "Red-haired ranger",
      age: 31,
      job: "Scout",
      likes: "Rain",
      referenceIds: [],
      portrait: { jobId: jobs[0], sheet: true },
    },
    {
      name: "Ivo",
      description: "Tall smith",
      referenceIds: [],
      portrait: { jobId: jobs[1], sheet: true },
    },
  ]);
  assert.match(texts(reply), /^Saved Mara, Ivo in Library › Characters/);
  // A name already in use queues nothing.
  f.characters.push({
    id: "chr-1",
    name: "Mara",
    description: "",
    referenceIds: [],
    references: [],
  });
  const before = f.submitted.length;
  await failure(client, "create_characters", {
    characters: [{ name: "mara", description: "Ranger", portrait: "A ranger" }],
  });
  // So is the same name with a word added, or the same looks under another name.
  const renamed = await call(client, "create_characters", {
    characters: [{ name: "Her Mara", description: "Ranger", portrait: "A ranger" }],
  });
  assert.equal(renamed.isError, true);
  assert.match(texts(renamed), /Her Mara looks like Mara/);
  await failure(client, "create_characters", {
    characters: [
      { name: "Cora", description: "Ranger", portrait: "A ranger" },
      { name: "Wren", description: " ranger", portrait: "A smith" },
    ],
  });
  await failure(client, "create_characters", {
    characters: [
      { name: "Cora", description: "Ranger", portrait: "A ranger" },
      { name: " cora ", description: "Smith", portrait: "A smith" },
    ],
  });
  await failure(client, "create_characters", {
    characters: [{ name: "Cora", description: "", portrait: "A ranger" }],
  });
  // A child's age is kept as given.
  const young = await call(client, "create_characters", {
    characters: [{ name: "Kit", description: "Ranger", portrait: "A ranger", age: 16 }],
  });
  assert.notEqual(young.isError, true, texts(young));
  assert.equal(f.submitted.length, before + 1);
});

test("models lists the account's characters, and generate applies one by name: its first image goes in and its lead starts each prompt", async (t) => {
  const f = await fixture(t);
  const client = await f.client("alice");
  const uploaded = data(
    await call(client, "upload", { content_base64: png.toString("base64"), filename: "mara.png" }),
  );
  const assetId = uploaded.asset?.id || uploaded.id || uploaded.asset_id;
  f.characters.push({
    id: "chr-mara",
    name: "Mara",
    description: "red-haired ranger, green cloak",
    referenceIds: [assetId, "side-view"],
    references: [{ id: assetId }, { id: "side-view" }],
  });
  assert.equal(data(await call(client, "models")).characters, undefined);
  assert.deepEqual(data(await call(client, "models", { include_cards: true })).characters, [
    { id: "chr-mara", name: "Mara", description: "red-haired ranger, green cloak", images: 2 },
  ]);
  // Identity lock: the named fixture profile starts from a reference (img2img), so it can't hold
  // Mara's face and the call is refused, saying how to go on.
  const forest = { profile_id: imageProfile.id, prompts: ["Walking through a misty forest"] };
  const refused = await call(client, "generate", { ...forest, character: ["mara"] });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /can't hold Mara's face.*any_model: true/);
  assert.equal(f.submitted.length, 0);
  // When the user insists, the card's image stays out (its pose and layout would carry over), the
  // chat's prompt runs as written so its own edits to looks hold, and the reply warns.
  const reply = await call(client, "generate", {
    ...forest,
    character: ["mara"],
    any_model: true,
  });
  assert.notEqual(reply.isError, true);
  assert.deepEqual(f.submitted[0].referenceAssets, []);
  assert.equal(f.submitted[0].prompt, "Walking through a misty forest");
  assert.match(
    reply.content[0].text,
    /can't take Mara's image as a reference, so only your prompts carry the character/,
  );
  await failure(client, "generate", { prompts: ["A tree"], character: ["Nobody"] });
  // A set made with a character carries it, and is named for it unless the chat named the set.
  await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["At a campfire", "On a cliff"],
    character: ["Mara"],
    any_model: true,
  });
  assert.deepEqual(
    f.submitted.slice(-2).map(({ resultSet }) => [resultSet.title, resultSet.character]),
    [
      ["Mara", { id: "chr-mara", name: "Mara" }],
      ["Mara", { id: "chr-mara", name: "Mara" }],
    ],
  );
  await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["At a campfire", "On a cliff"],
    character: ["Mara"],
    title: "Ranger Days",
    any_model: true,
  });
  assert.equal(f.submitted.at(-1).resultSet.title, "Ranger Days");
  await generate(client, {
    profile_id: imageProfile.id,
    prompts: ["At a campfire", "On a cliff"],
    character: ["Mara"],
    titles: ["Mara by Firelight", "Cliffside Watch"],
    any_model: true,
  });
  assert.deepEqual(
    f.submitted.slice(-2).map(({ resultSet }) => [resultSet.title, resultSet.variation]),
    [
      ["Mara by Firelight & Cliffside Watch", "Mara by Firelight"],
      ["Mara by Firelight & Cliffside Watch", "Cliffside Watch"],
    ],
  );
  // Make Sheet queues in Studio, which writes its prompt; the reply links its one result.
  const before = f.submitted.length;
  const preview = await call(client, "generate", {
    character: ["Mara"],
    character_sheet: true,
    preview: true,
  });
  assert.equal(preview.isError, true);
  assert.match(texts(preview), /Character sheets can't be previewed/);
  assert.equal(f.characters[0].sheet, undefined);
  const sheet = await call(client, "generate", { character: ["Mara"], character_sheet: true });
  assert.notEqual(sheet.isError, true, sheet.content?.[0]?.text);
  assert.equal(f.submitted.length, before);
  assert.equal(f.characters[0].sheet.status, "making");
  assert.equal(data(sheet).jobs[0].job_id, "sheet-job");
  assert.match(sheet.content[0].text, /^Queued Mara's character sheet on Qwen-Image 2\.1/);
  await failure(client, "generate", {
    character: ["Mara"],
    character_sheet: true,
    prompts: ["A tree"],
  });
  // Models that edit with references take the card's image for new scenes, a family that keeps
  // characters before any other.
  const editor = (id, extra) => ({
    ...structuredClone(imageProfile),
    id,
    label: id,
    editReferences: true,
    ...extra,
  });
  await f.profiles([
    structuredClone(imageProfile),
    editor("editor"),
    editor("keeper", { keepsCharacters: true }),
  ]);
  // Without a named model a scene goes to it with only the card's first image: a second view of
  // one person is drawn as a second person.
  const scene = f.submitted.length;
  await call(client, "generate", { prompts: ["At the harbour"], character: ["Mara"] });
  assert.equal(f.submitted[scene].profileId, "keeper");
  assert.deepEqual(f.submitted[scene].referenceAssets, [{ slot: "reference", assetId }]);
  assert.equal(
    f.submitted[scene].prompt,
    withCharacter("At the harbour", "red-haired ranger, green cloak"),
  );
  // Two characters share a run on a model with room for both: each first image in order and each
  // lead, Mara's first, which the run numbers (character-sheets.js characterPrompt).
  f.characters.push({
    id: "chr-ivo",
    name: "Ivo",
    description: "tall sailor",
    referenceIds: ["ivo-face"],
    references: [{ id: "ivo-face" }],
  });
  const pair = { prompts: ["Sharing a meal"], character: ["Mara", "Ivo"] };
  await failure(client, "generate", pair);
  await f.profiles([
    structuredClone(imageProfile),
    editor("keeper", {
      keepsCharacters: true,
      mediaInputs: ["first", "second"].map((id) => ({ id, kind: "image", min: 0, max: 1 })),
    }),
  ]);
  const both = f.submitted.length;
  const paired = await call(client, "generate", { ...pair, count: 2 });
  assert.notEqual(paired.isError, true, paired.content?.[0]?.text);
  assert.deepEqual(f.submitted[both].referenceAssets, [
    { slot: "first", assetId },
    { slot: "second", assetId: "ivo-face" },
  ]);
  assert.equal(
    f.submitted[both].prompt,
    withCharacter(withCharacter("Sharing a meal", "tall sailor"), "red-haired ranger, green cloak"),
  );
  assert.equal(f.submitted[both].resultSet.title, "Mara & Ivo");
  assert.equal(f.submitted[both].resultSet.character, undefined);
  f.characters.pop();
  // Shots: Studio writes each prompt itself, an outfit card by name giving its own description and
  // other words staying as they are; models lists the cards.
  f.outfits.push({
    id: "out-1",
    name: "Raincoat",
    description: "a yellow raincoat and black boots",
  });
  f.outfits.push(
    { id: "out-suit", name: "Suit", description: "a grey suit", rating: "disliked" },
    { id: "out-cloak", name: "Cloak", description: "a blue cloak", rating: "liked" },
  );
  assert.deepEqual(data(await call(client, "models", { include_cards: true })).outfits, [
    { id: "out-cloak", name: "Cloak", description: "a blue cloak", rating: "liked" },
    { id: "out-1", name: "Raincoat", description: "a yellow raincoat and black boots" },
  ]);
  const shot = { scene: "a rainy street at night", action: "walking", camera: "full-length shot" };
  const shots = await call(client, "generate", {
    character: ["Mara"],
    shots: [
      { ...shot, outfit: "raincoat" },
      { ...shot, outfit: "a green gown" },
    ],
  });
  assert.notEqual(shots.isError, true, shots.content?.[0]?.text);
  const description = "red-haired ranger, green cloak";
  assert.deepEqual(
    f.submitted.slice(-2).map((job) => [job.profileId, job.prompt]),
    [
      [
        "keeper",
        composePrompt({
          character: description,
          ...shot,
          outfit: "a yellow raincoat and black boots",
        }),
      ],
      ["keeper", composePrompt({ character: description, ...shot, outfit: "a green gown" })],
    ],
  );
  await failure(client, "generate", { prompts: ["A tree"], shots: [shot] });
});

test("a character's image goes into an Identity slot, on a profile Studio picks first for it", async (t) => {
  const f = await fixture(t);
  const client = await f.client("alice");
  const upload = async (filename) => {
    const uploaded = data(
      await call(client, "upload", { content_base64: png.toString("base64"), filename }),
    );
    return uploaded.asset?.id || uploaded.id || uploaded.asset_id;
  };
  const face = await upload("mara.png");
  const pose = await upload("pose.png");
  const alternate = `gallery:${"a".repeat(320)}`;
  f.characters.push({
    id: "chr-mara",
    name: "Mara",
    description: "red-haired ranger, green cloak",
    referenceIds: [face, alternate],
    references: [{ id: face }, { id: alternate }],
  });
  // Neither edits with references; only the second keeps a face, through its Identity slot.
  await f.profiles([
    structuredClone(imageProfile),
    {
      ...structuredClone(imageProfile),
      id: "pulid",
      label: "pulid",
      mediaInputs: [
        { id: "start", kind: "image", min: 0, max: 1, required: false },
        { id: "face", kind: "image", role: "identity", min: 0, max: 1, required: false },
      ],
    },
  ]);
  const reply = await call(client, "generate", {
    prompts: ["At the harbour"],
    character: ["Mara"],
    reference_asset_ids: [pose],
  });
  assert.notEqual(reply.isError, true, reply.content?.[0]?.text);
  assert.equal(f.submitted[0].profileId, "pulid");
  assert.deepEqual(f.submitted[0].referenceAssets, [
    { slot: "start", assetId: pose },
    { slot: "face", assetId: face },
  ]);
  const useAlternate = {
    prompts: ["Reading beside a window"],
    character: ["Mara"],
    character_reference: alternate,
    reference_asset_ids: [pose],
  };
  const preview = await call(client, "generate", { ...useAlternate, preview: true });
  assert.match(texts(preview), new RegExp(`Character reference: ${alternate}`));
  assert.equal(f.submitted.length, 1);
  await failure(client, "generate", { ...useAlternate, character_reference: pose });
  await failure(client, "generate", { ...useAlternate, character: undefined });
  await failure(client, "generate", {
    ...useAlternate,
    profile_id: imageProfile.id,
    any_model: true,
  });
  assert.equal(f.submitted.length, 1);
  const used = await call(client, "generate", useAlternate);
  assert.notEqual(used.isError, true, used.content?.[0]?.text);
  assert.deepEqual(f.submitted.at(-1).referenceAssets, [
    { slot: "start", assetId: pose },
    { slot: "face", assetId: alternate },
  ]);
  assert.deepEqual(f.characters[0].referenceIds, [face, alternate]);
});

test("behind STUDIO_CARD_IMAGES a shot's outfit and scene images follow the character's where slots take them, else stay words", async (t) => {
  const f = await fixture(t);
  const client = await f.client("alice");
  const upload = async (filename) => {
    const uploaded = data(
      await call(client, "upload", { content_base64: png.toString("base64"), filename }),
    );
    return uploaded.asset?.id || uploaded.id || uploaded.asset_id;
  };
  const [face, coat, harbour] = [
    await upload("mara.png"),
    await upload("coat.png"),
    await upload("harbour.png"),
  ];
  f.characters.push({
    id: "chr-mara",
    name: "Mara",
    description: "red-haired ranger",
    referenceIds: [face],
    references: [{ id: face }],
  });
  f.outfits.push({
    id: "out-1",
    name: "Raincoat",
    description: "a yellow raincoat",
    references: [{ id: coat }],
  });
  f.scenes.push({
    id: "scn-1",
    name: "Harbour",
    description: "a harbour at dawn",
    references: [{ id: harbour }],
  });
  const slot = (id, role) => ({
    id,
    kind: "image",
    ...(role ? { role } : {}),
    min: 0,
    max: 1,
    required: false,
  });
  // Guiding roles (#474): the face to Identity, the outfit to Style, the scene to Pose/Layout.
  await f.profiles([
    {
      ...structuredClone(imageProfile),
      id: "guided",
      label: "guided",
      mediaInputs: [
        slot("start", "start"),
        slot("face", "identity"),
        slot("look", "style"),
        slot("pose", "layout"),
      ],
    },
  ]);
  const shoot = async (action) => {
    const before = f.submitted.length;
    const reply = await call(client, "generate", {
      character: ["Mara"],
      shots: [{ outfit: "Raincoat", scene: "Harbour", action }],
    });
    assert.notEqual(reply.isError, true, reply.content?.[0]?.text);
    return { text: reply.content[0].text, job: f.submitted[before] };
  };
  // Off by default: the cards are words only, as before.
  const off = await shoot("walking");
  assert.deepEqual(off.job.referenceAssets, [{ slot: "face", assetId: face }]);
  process.env.STUDIO_CARD_IMAGES = "1";
  t.after(() => delete process.env.STUDIO_CARD_IMAGES);
  const on = await shoot("walking slowly");
  assert.deepEqual(on.job.referenceAssets, [
    { slot: "face", assetId: face },
    { slot: "look", assetId: coat },
    { slot: "pose", assetId: harbour },
  ]);
  assert.doesNotMatch(on.text, /described in words/);
  const beforeChunks = f.submitted.length;
  data(
    await call(client, "generate", {
      character: ["Mara"],
      count: 2,
      shots: Array.from({ length: 6 }, (_, index) => ({
        outfit: index === 5 ? "a green gown" : "Raincoat",
        scene: "Harbour",
        action: `walking past dock ${index + 1}`,
      })),
    }),
  );
  const chunks = f.submitted.slice(beforeChunks);
  assert.equal(chunks.length, 6);
  assert.equal(new Set(chunks.map((job) => job.queueSet)).size, 1);
  for (const [index, job] of chunks.entries())
    assert.deepEqual(job.referenceAssets, [
      { slot: "face", assetId: face },
      ...(index === 5 ? [] : [{ slot: "look", assetId: coat }]),
      { slot: "pose", assetId: harbour },
    ]);
  // A named angle sends its camera and image; another camera is a new viewpoint, kept by the layout.
  const pier = await upload("pier.png");
  Object.assign(f.scenes[0], {
    references: [{ id: harbour }, { id: pier }],
    layout: "boats moored on the left, lighthouse at the end of the pier",
    angles: [{ name: "Pier", camera: "From the end of the pier", referenceId: pier }],
  });
  const angled = async (camera) => {
    const before = f.submitted.length;
    data(
      await call(client, "generate", {
        character: ["Mara"],
        shots: [{ scene: "Harbour", action: "waiting", camera }],
      }),
    );
    return f.submitted[before];
  };
  const named = await angled("pier");
  assert.deepEqual(named.referenceAssets.at(-1), { slot: "pose", assetId: pier });
  assert.match(
    named.prompt,
    /Boats moored on the left, lighthouse at the end of the pier\. Waiting\. From the end of the pier\.$/,
  );
  const fresh = await angled("Low angle from the water");
  assert.deepEqual(fresh.referenceAssets, [{ slot: "face", assetId: face }]);
  assert.match(fresh.prompt, /Waiting\. Low angle from the water\.$/);
  // An editing model with one spare slot takes the outfit's image; the scene stays words.
  await f.profiles([
    {
      ...structuredClone(imageProfile),
      id: "editor",
      label: "editor",
      editReferences: true,
      keepsCharacters: true,
      mediaInputs: [slot("image1"), slot("image2")],
    },
  ]);
  const tight = await shoot("running");
  assert.deepEqual(tight.job.referenceAssets, [
    { slot: "image1", assetId: face },
    { slot: "image2", assetId: coat },
  ]);
  assert.match(tight.text, /Scene described in words; this model takes 2 references\./);
});

test("image Result returns one short linked preview that opens the unchanged original", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=fixture.png" }],
  });
  const before = f.requests.length;
  const result = await call(client, "result", { job_id: id });
  assert.notEqual(result.isError, true);
  assert.ok(f.requests.slice(before).every((request) => !request.path.startsWith("/generate")));
  // Only the instruction and the markdown: no image bytes, JSON echo or resource link enter the chat.
  assert.deepEqual(
    result.content.map((item) => item.type),
    ["text"],
  );
  const [link] = files(result);
  const [preview] = previews(result);
  assert.match(link, /^https:\/\/studio\.example\.test\/mcp\/results\/[A-Za-z0-9]{10}$/);
  assert.equal(preview, `${link}.jpg`);
  // The image opens its page, not the bare file, which shows it without sign-in.
  const page = await fetch(localLink(f, links(result)[0]));
  assert.notEqual(links(result)[0], link);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /^text\/html/);
  const html = await page.text();
  assert.ok(html.includes(`<a href="${link}"><img src="${preview}"`), html);
  assert.match(html, /<figcaption>#1<\/figcaption>/);
  assert.match(
    result.content[0].text,
    /\n\n\*\*#1\*\* · Fixture Image\n\[!\[#1\]\([^)]+\.jpg\)\]\([^)]+\)$/,
  );
  assert.doesNotMatch(result.content[0].text, /View Original|\[Download/);
  const response = await fetch(localLink(f, link));
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("content-disposition"), "inline");
  const small = await fetch(localLink(f, preview));
  assert.equal(small.status, 200);
  assert.equal(small.headers.get("content-type"), "image/jpeg");
  assert.equal((await sharp(Buffer.from(await small.arrayBuffer())).metadata()).format, "jpeg");
  const tampered = localLink(f, link).replace(/.$/, (value) => (value === "a" ? "b" : "a"));
  assert.equal((await fetch(tampered)).status, 404);
  const status = data(await call(client, "status", { job_id: id }));
  assert.ok(status.outputs.length);
  for (const output of status.outputs)
    assert.match(output.url, /^https:\/\/studio\.example\.test\/mcp\/results\//);
});

test("Result reads current per-output user feedback for single, all and set requests", async (t) => {
  const f = await fixture(t);
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const generated = await generate(alice, { count: 3 });
  const id = jobId(generated);
  const job = f.jobs.get(id);
  Object.assign(job, {
    status: "done",
    outputs: ["liked", "disliked", undefined].map((rating, index) => ({
      url: `/comfy/view?filename=feedback-${index}.png`,
      ...(rating ? { rating } : {}),
    })),
  });
  const expected = ["liked", "disliked", "unrated"].map((rating, output_index) => ({
    ref: `#${job.numbers[output_index]}`,
    job_id: id,
    output_index,
    rating,
  }));
  const read = async (job_id, feedback) => {
    const before = f.requests.length;
    const reply = await call(alice, "result", { job_id });
    const body = data(reply);
    assert.deepEqual(
      (body.outputs || body.results.find((item) => item.job_id === id).outputs).map(
        ({ link, ...output }) => output,
      ),
      feedback,
    );
    const rated = feedback.filter(({ rating }) => rating !== "unrated");
    const recorded = /Recorded user feedback: (.+)/.exec(texts(reply));
    assert.deepEqual(recorded && JSON.parse(recorded[1]), rated.length ? rated : null);
    assert.equal(
      f.requests.slice(before).filter((item) => item.path === `/gallery/jobs/${id}`).length,
      1,
    );
    assert.equal(links(reply).length, 1);
    return body;
  };
  await read(id, expected);
  job.outputs[0].rating = "disliked";
  delete job.outputs[1].rating;
  expected[0].rating = "disliked";
  expected[1].rating = "unrated";
  assert.equal((await read("#2", [expected[1]])).ref, "#2");
  const { outputs } = data(await call(alice, "status", { job_id: id }));
  await read(outputs[2].url, [expected[2]]);
  assert.equal(
    await studioLink(f, outputs[2].link),
    `https://studio.example.test/images/${job.numbers[2]}`,
  );
  const fromViewerLink = await read(outputs[2].link, [expected[2]]);
  assert.equal(fromViewerLink.link, outputs[2].link);
  const { asset } = data(await call(alice, "reuse", { job_id: outputs[2].url, mode: "reference" }));
  assert.equal(asset.galleryItemId, `${id}-2`);
  const refsBefore = f.requests.filter(
    ({ path }) => path === "/reference-assets/from-gallery",
  ).length;
  await failure(bob, "reuse", { job_id: outputs[2].url, mode: "reference" });
  await failure(bob, "generate", { prompts: ["A landscape"], reference_asset_ids: [asset.id] });
  assert.equal(
    f.requests.filter(({ path }) => path === "/reference-assets/from-gallery").length,
    refsBefore,
  );
  await read("all", expected);
  await read(generated.set, expected);
  const pending = (await generate(alice, { prompts: ["Still running"] })).jobs[0];
  const failed = (await generate(alice, { prompts: ["Failed work"] })).jobs[0];
  f.jobs.get(failed.job_id).status = "failed";
  const all = await read("all", expected);
  assert.equal(all.status, "running");
  for (const [{ job_id, ref, link }, status] of [
    [pending, "running"],
    [failed, "failed"],
  ])
    assert.deepEqual(
      all.results.find((item) => item.job_id === job_id),
      {
        ref,
        job_id,
        status,
        link,
      },
    );
  await failure(bob, "result", { job_id: id });
  await failure(bob, "result", { job_id: "all" });
  const bobsId = jobId(await generate(bob));
  Object.assign(f.jobs.get(bobsId), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=bobs.png", rating: "liked" }],
  });
  const bobsResults = data(await call(bob, "result", { job_id: "all" })).results;
  assert.equal(bobsResults.length, 1);
  assert.equal(bobsResults[0].job_id, bobsId);
  assert.equal(bobsResults[0].outputs[0].rating, "liked");
  await read("all", expected);
  assert.equal(f.submitted.length, 4);
  assert.equal(f.downloads.length, 0);
});

test("Search and Review distinguish recorded user ratings from visual judgement", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client, { count: 2 }));
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [
      { url: "/comfy/view?filename=liked.png", rating: "liked" },
      { url: "/comfy/view?filename=unrated.png" },
    ],
  });
  const search = await call(client, "search");
  assert.deepEqual(
    data(search).results.map(({ rating }) => rating),
    ["liked", "unrated"],
  );
  assert.match(texts(search), /user feedback: liked/);
  assert.match(texts(search), /user feedback: unrated/);
  const tooMany = await call(client, "review", { job_id: "#2", also: Array(84).fill("#2") });
  assert.equal(tooMany.isError, true);
  assert.match(texts(tooMany), /also takes at most 9 images; review the rest in another call/);
  const review = await call(client, "review", { job_id: "#2" });
  const record = JSON.parse(
    texts(review)
      .split("\n")
      .find((line) => line.startsWith("{")),
  );
  assert.equal(record.ref, "#2");
  assert.equal(record.job_id, id);
  assert.equal(record.output_index, 1);
  assert.equal(record.rating, "unrated");
});

test("video results return signed links without eagerly downloading video bytes", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client, { profile_id: videoProfile.id }));
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=fixture.mp4" }],
  });
  const result = await call(client, "result", { job_id: id });
  assert.notEqual(result.isError, true);
  assert.equal(links(result).length, 1);
  assert.equal(previews(result).length, 0);
  assert.equal(f.downloads.length, 0);
});

test("unsafe result URLs never produce previews, references or download links", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  const job = f.jobs.get(id);
  for (const value of [
    { outputs: [{ url: "https://external.invalid/private.png" }] },
    { outputs: [{ url: "//external.invalid/private.png" }] },
    { outputs: [{ url: "/api/settings/secret" }] },
  ]) {
    Object.assign(job, { status: "done", ...value });
    const status = await call(client, "status", { job_id: id });
    if (!status.isError) assert.deepEqual(data(status).outputs, []);
    else assert.equal(links(status).length, 0);
    await failure(client, "result", { job_id: id });
    await failure(client, "reuse", { job_id: id });
    assert.equal(f.assets.size, 0);
  }
});

test("pending Result and Status return without polling, downloading or generating again", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  for (const name of ["status", "result"]) {
    const before = f.requests.filter((request) => request.path.startsWith("/jobs/")).length;
    const result = await call(client, name, { job_id: id });
    assert.notEqual(result.isError, true);
    assert.equal(
      f.requests.filter((request) => request.path.startsWith("/jobs/")).length,
      before + 1,
    );
    assert.equal(links(result).length, 0);
  }
  assert.equal(f.submitted.length, 1);
});

test("hiding a completed output revokes existing signed links and prevents result reuse", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=visible.png" }],
  });
  const result = await call(client, "result", { job_id: id });
  const [link] = files(result);
  assert.ok(link);
  f.jobs.get(id).gallery = [];
  const before = f.downloads.length;
  assert.equal((await fetch(localLink(f, link))).status, 404);
  assert.equal((await fetch(localLink(f, previews(result)[0]))).status, 404);
  await failure(client, "result", { job_id: id });
  await failure(client, "reuse", { job_id: id });
  assert.equal(f.downloads.length, before);
});

test("owned completed results remain available after the transient job expires", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  Object.assign(f.jobs.get(id), {
    status: "missing",
    outputs: [],
    gallery: [
      {
        id: "retained-gallery-output",
        jobId: id,
        index: 0,
        status: "done",
        type: "image",
        url: "/comfy/view?filename=retained.png",
      },
    ],
  });
  const before = f.requests.length;
  const result = await call(client, "result", { job_id: id });
  assert.notEqual(result.isError, true);
  assert.deepEqual(
    f.requests.slice(before).map((request) => request.path),
    [`/jobs/${id}`, `/gallery/jobs/${id}`, "/comparisons"],
  );
  assert.equal(links(result).length, 1);
  const reused = data(await call(client, "reuse", { job_id: id, mode: "reference" }));
  assert.equal(reused.asset.galleryItemId, "retained-gallery-output");
  assert.equal(f.downloads.length, 0);
});

test("invalid generation controls, references and excessive batches fail before submission", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  for (const arguments_ of [
    { profile_id: "unavailable-profile" },
    { prompts: [] },
    { prompts: [""] },
    { prompts: Array.from({ length: 501 }, (_, index) => `Prompt ${index}`) },
    { count: 0 },
    { count: 501 },
    { count: 500, seed: Number.MAX_SAFE_INTEGER - 5 },
    { count: 126, prompts: ["One", "Two", "Three", "Four"] },
    { cfg: 21 },
    { denoise: 1.1 },
    { sampler: "unsupported" },
    { face_detail: true },
    { reference_asset_ids: ["unowned-asset"] },
    { loras: [{ name: "unavailable-effect.safetensors", strength: 1 }] },
  ])
    await failure(client, "generate", {
      profile_id: imageProfile.id,
      prompts: ["A tree"],
      ...arguments_,
    });
  assert.equal(f.submitted.length, 0);
  // Every refusal is one line that names what to fix.
  const invalid = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    cfg: "high",
    count: 0,
  });
  assert.equal(invalid.isError, true);
  assert.match(
    invalid.content[0].text,
    /^Fix the generate arguments: count: [^\n]+; cfg: [^\n]+\.$/,
  );
  // Over the per-call limit, the refusal says how to split the set.
  assert.equal(
    texts(
      await call(client, "generate", {
        profile_id: imageProfile.id,
        prompts: ["A tree"],
        count: 501,
      }),
    ),
    "Fix the generate arguments: count: Too big: expected number to be <=500. One call queues at most 500 images (prompts × count); split a bigger set into calls made one after another.",
  );
  // A control that changes the result is refused where the profile has none; one it sets itself is left out.
  await f.profiles([{ ...imageProfile, capabilities: {} }]);
  await failure(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    denoise: 0.5,
  });
  assert.equal(f.submitted.length, 0);
});

test("invalid uploads and unsupported waits are refused without accessing another job", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  await failure(client, "upload", { content_base64: "not-an-image", filename: "reference.png" });
  // A chat host that can't pass the attachment sends nothing; the refusal says what to do instead.
  const empty = await call(client, "upload", { content_base64: "" });
  assert.equal(empty.isError, true);
  assert.match(
    texts(empty),
    /search with uploads: true.*Omit query.*reference_asset_ids.*upload_link.*wait for their upload/,
  );
  const speck = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#000" } })
    .png()
    .toBuffer();
  await failure(client, "upload", { content_base64: speck.toString("base64") });
  assert.equal(f.assets.size, 0);
  const id = jobId(await generate(client));
  const before = f.requests.length;
  for (const [name, maximum] of [
    ["status", 20],
    ["result", 20],
  ])
    for (const wait_seconds of [-1, maximum + 1])
      await failure(client, name, { job_id: id, wait_seconds });
  assert.equal(f.requests.length, before);
});

test("guide packs retain compact discovery, profile modes and reviewed variants", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-native-mcp-prompting-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "guides", "prompting.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      families: { flux: { image: "fixture-pack" } },
      packs: {
        "fixture-pack": {
          default_mode: "image",
          modes: {
            image: { example: "A tree", rules: ["Describe the scene"] },
            reference: { example: "Move the camera", rules: ["Preserve the subject"] },
          },
          sources: ["https://example.test/model"],
          summary: "Fixture scene guidance",
        },
      },
      profiles: {
        [imageProfile.id]: { pack: "fixture-pack", mode: "reference", variant: "quick" },
      },
      reviewed_on: "2026-10-18",
      variants: { quick: { rules: ["Keep the request concise"] } },
    }),
  );
  const f = await fixture(t, { dataDir: dir });
  const client = await f.client();
  // Guides stay in the detail; the compact list carries only each profile's id and label.
  assert.deepEqual(data(await call(client, "models", { kind: "image" })), {
    image: [`${imageProfile.id} — ${imageProfile.label}`],
    needs_setup: { "not-ready": "Its files or nodes aren't ready." },
  });
  const detail = data(
    await call(client, "models", { profile_id: imageProfile.id, full_guide: true }),
  ).prompting;
  assert.equal(detail.mode.id, "reference");
  assert.deepEqual(detail.mode.rules, ["Preserve the subject"]);
  assert.equal(detail.variant.id, "quick");
  assert.equal(detail.reviewed_on, "2026-10-18");
});

test("Generate without a wait never fetches results, and unavailable retrieval falls back to queued", async (t) => {
  const f = await fixture(t);
  f.completeOnSubmit();
  f.jobLookupFails(true);
  const client = await f.client();
  await call(client, "models", { profile_id: imageProfile.id });
  const result = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    count: 1,
  });
  assert.notEqual(result.isError, true);
  assert.equal(
    result.content.some((item) => item.type === "image"),
    false,
  );
  assert.equal(f.submitted.length, 1);
  // Only the read for its end time, which fails here, so the links return at once.
  assert.equal(f.requests.filter((request) => request.path.startsWith("/jobs/")).length, 1);
  assert.equal(
    f.requests.some((request) => request.path.startsWith("/gallery")),
    false,
  );
  assert.equal(f.downloads.length, 0);
  const waited = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    count: 1,
    wait_seconds: 1,
  });
  assert.equal(waited.isError, true);
  assert.match(texts(waited), /Unrecognized key: "wait_seconds"/);
  assert.equal(f.submitted.length, 1);
  assert.equal(f.downloads.length, 0);
});

test("background Result collects a later completion without another submission", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  setTimeout(
    () =>
      Object.assign(f.jobs.get(id), {
        status: "done",
        outputs: [{ url: "/comfy/view?filename=later.png" }],
      }),
    25,
  );
  const result = await call(client, "result", {
    job_id: id,
    wait_seconds: 20,
  });
  assert.notEqual(result.isError, true);
  assert.equal(data(result).status, "done");
  assert.ok(result.content.every((item) => item.type === "text"));
  assert.equal(f.downloads.length, 0);
  // Self-sufficient: the woken agent renders this markdown without another Result call.
  const [message] = result.content;
  assert.match(
    message.text,
    /\n\n\*\*#1\*\* · Fixture Image\n\[!\[#1\]\(https:\/\/studio\.example\.test\/mcp\/results\/[A-Za-z0-9]{10}\.jpg\)\]\(https:\/\/studio\.example\.test\/mcp\/results\/[A-Za-z0-9]{10}\)$/,
  );
  assert.match(message.text, /Stop here unless the user asked for a review\./);
  const original = await fetch(localLink(f, files(result)[0]));
  assert.equal(original.status, 200);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), png);
  assert.equal(data(result).ref, "#1");
  const preview = await call(client, "result", {
    job_id: id,
    wait_seconds: 0,
  });
  assert.deepEqual(links(preview), links(result), "the same output keeps its short link");
  assert.equal(f.submitted.length, 1);
});

test("video job links play without sign-in and open the Videos viewer without kind in prompt metadata", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const {
    jobs: [job],
  } = await generate(client, {
    profile_id: videoProfile.id,
    prompts: ["Waves rolling in"],
  });
  const rows = ownership(f.dataDir);
  const { kind: _kind, ...record } = rows.prompt(job.job_id);
  rows.setPrompt(job.job_id, record);
  assert.equal(await studioLink(f, job.link), "https://studio.example.test/videos/1");
  assert.match(await (await fetch(localLink(f, job.link))).text(), /Still generating/);
  // Once done, its page plays the video, whose link answers a player's byte ranges.
  finish(f, "mp4");
  const [, src] = /<video src="([^"]+)"/.exec(await (await fetch(localLink(f, job.link))).text());
  const part = await fetch(localLink(f, src), { headers: { range: "bytes=0-3" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 0-3/${png.length}`);
  assert.equal((await part.arrayBuffer()).byteLength, 4);
});

test("explicit status waiting has a bounded deadline and terminal jobs return without waiting", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  const started = performance.now();
  assert.equal(
    data(await call(client, "status", { job_id: id, wait_seconds: 1 })).status,
    "running",
  );
  assert.ok(performance.now() - started < 3000);
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=terminal.png" }],
  });
  const terminal = performance.now();
  assert.equal(data(await call(client, "status", { job_id: id, wait_seconds: 20 })).status, "done");
  assert.ok(performance.now() - terminal < 1000);
});

test("signed links do not expire, preserve the configured public path and cannot cross studio audiences", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-native-mcp-audience-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = await fixture(t, {
    dataDir: dir,
    environment: { STUDIO_MCP_PUBLIC_URL: "https://studio.example.test/nested/studio" },
  });
  const client = await f.client();
  const id = jobId(await generate(client));
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=original.png" }],
  });
  const [url] = files(await call(client, "result", { job_id: id }));
  assert.match(url, /^https:\/\/studio\.example\.test\/nested\/studio\/mcp\/results\//);
  const local = f.base + new URL(url).pathname.replace("/nested/studio", "");
  assert.equal((await fetch(local)).status, 200);
  const second = await fixture(t, {
    dataDir: dir,
    environment: { STUDIO_MCP_PUBLIC_URL: "https://another-studio.example.test" },
  });
  second.jobs.set(id, f.jobs.get(id));
  assert.equal((await fetch(second.base + new URL(local).pathname)).status, 404);
  const now = Date.now();
  // Still valid much later; hiding or deleting the output is what ends a link.
  const clock = t.mock.method(Date, "now", () => now + 90 * 24 * 60 * 60 * 1000);
  try {
    assert.equal((await fetch(local)).status, 200);
  } finally {
    clock.mock.restore();
  }
  // Sealed links issued before short links keep opening the same output.
  const sealed = new McpMedia({
    dataDir: fs.mkdtempSync(path.join(dir, "sealed-")),
    publicUrl: "https://studio.example.test/nested/studio",
    signingKey: savedDocument(dir, "mcp-signing-key"),
  });
  const legacy = `${f.base}/mcp/results/${sealed.token(ownership(dir).jobOwner(id), id, 0)}`;
  assert.match(legacy, /\/mcp\/results\/v2\./);
  assert.equal((await fetch(legacy)).status, 200);
});

test("MCP serves browser-based clients and still rejects rebound hosts and oversized forwarded identities", async (t) => {
  const f = await fixture(t);
  const message = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  for (const [headers, status] of [
    [{ Origin: "https://hostile.example.test" }, 200],
    [{ Origin: "null" }, 403],
    [{ Host: "rebound.example.test" }, 403],
    [{ "x-ai-user-id": "x".repeat(257) }, 400],
  ]) {
    const requestHeaders = {
      authorization: `Bearer ${mediaKey}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...headers,
    };
    // Fetch normalises Host, so use the native HTTP client for the rebinding case.
    const actual = headers.Host
      ? await new Promise((resolve, reject) => {
          const request = http.request(
            f.base + "/mcp",
            { method: "POST", headers: requestHeaders },
            (response) => {
              response.resume();
              response.once("end", () => resolve(response.statusCode));
            },
          );
          request.once("error", reject);
          request.end(message);
        })
      : (await fetch(f.base + "/mcp", { method: "POST", headers: requestHeaders, body: message }))
          .status;
    assert.equal(actual, status, JSON.stringify(headers));
  }
  assert.equal(f.requests.length, 0);
  // A cross-origin call reads back: MCP takes no ambient credentials, so a browser client (a Grok connector)
  // gets the CORS headers and the client's own token does the authorising.
  const crossed = await fetch(f.base + "/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${mediaKey}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      origin: "https://grok.example.test",
    },
    body: message,
  });
  assert.equal(crossed.headers.get("access-control-allow-origin"), "https://grok.example.test");
  // Its preflight gets the headers it needs, without a credential, and OAuth discovery misses cleanly.
  const preflight = await fetch(f.base + "/mcp", {
    method: "OPTIONS",
    headers: {
      origin: "https://grok.example.test",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://grok.example.test");
  assert.match(preflight.headers.get("access-control-allow-headers"), /authorization/);
  assert.equal((await fetch(f.base + "/.well-known/oauth-protected-resource")).status, 404);
});

test("reference-mode capabilities override text controls without losing the profile LoRA options", async (t) => {
  const f = await fixture(t);
  await f.profiles([
    {
      ...imageProfile,
      imageModes: {
        generate: {
          capabilities: { ...imageProfile.capabilities, negativePrompt: false, denoise: false },
          defaults: imageProfile.defaults,
        },
        reference: { capabilities: imageProfile.capabilities, defaults: imageProfile.defaults },
      },
    },
  ]);
  const client = await f.client();
  const details = data(await call(client, "models", { profile_id: imageProfile.id }));
  assert.equal(details.controls.negative_prompt, undefined);
  assert.equal(details.controls.denoise, undefined);
  assert.deepEqual(details.imageModes.reference.controls.negative_prompt, {});
  assert.ok(details.imageModes.reference.controls.denoise);
  assert.equal(details.loras_total, 2);
  const ignored = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    negative_prompt: "Blur",
  });
  assert.match(ignored.content[0].text, /negative_prompt was left out: .*no negative prompt input/);
  assert.equal(f.submitted.length, 1);
  assert.equal(f.submitted[0].negative, undefined);
  f.submitted.length = 0;
  const uploaded = data(await call(client, "upload", { content_base64: png.toString("base64") }));
  await generate(client, {
    reference_asset_ids: [uploaded.asset.id],
    negative_prompt: "Blur",
    denoise: 0.6,
    loras: [{ name: "fixture-effect.safetensors", strength: 0.7 }],
  });
  assert.equal(f.submitted[0].negative, "Blur");
  assert.equal(f.submitted[0].denoise, 0.6);
  assert.deepEqual(f.submitted[0].loras, [
    { name: "fixture-effect.safetensors", strength: 0.7, enabled: true },
  ]);
});

test("a chat image becomes the linked person's Upload and is refused for anyone else", async (t) => {
  const linked = {
    userId: "chat-upload-account",
    role: "user",
    authenticated: true,
    generationProfiles: [imageProfile.id],
    features: {},
  };
  const f = await fixture(t, {
    accountMode: true,
    environment: adminEnvironment,
    authenticateGatewayIdentity: (user) => (user === "librechat-linked" ? linked : null),
  });
  const send = (key, user) =>
    fetch(`${f.base}/mcp/uploads?name=beach.png`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/octet-stream",
        ...(user ? { "x-ai-user-id": user } : {}),
      },
      body: png,
    });
  for (const [key, user] of [
    [mediaKey, "librechat-unlinked"],
    [mediaKey, ""],
    [controlKey, "librechat-linked"],
  ])
    assert.equal((await send(key, user)).status, 403, `${key} ${user}`);
  assert.equal((await send("wrong", "librechat-linked")).status, 401);
  assert.equal(
    f.requests.filter((request) => request.path === "/reference-assets/upload").length,
    0,
  );
  const sent = await send(mediaKey, "librechat-linked");
  assert.equal(sent.status, 201);
  const { asset } = await sent.json();
  assert.equal(
    f.requests.findLast((request) => request.path === "/reference-assets/upload").account,
    linked.userId,
  );
  // Its own chats find the filename and take that asset as a reference.
  const client = await f.client("librechat-linked");
  const missed = await call(client, "search", {
    uploads: true,
    kind: "image",
    query: "incorrect-filename.png",
  });
  assert.deepEqual(data(missed).results, []);
  assert.match(texts(missed), /Omit query to check recent uploads.*use upload_link/);
  const [recent] = data(await call(client, "search", { uploads: true, kind: "image" })).results;
  assert.equal(recent.reference_asset_id, asset.id);
  const [match] = data(
    await call(client, "search", { uploads: true, kind: "image", query: "beach.png" }),
  ).results;
  assert.equal(match.reference_asset_id, asset.id);
  await generate(client, { reference_asset_ids: [match.reference_asset_id] });
  assert.equal(f.submitted.at(-1).referenceAssets[0].assetId, asset.id);
});

test("MCP selects a subject or background mask on an owned edit reference", async (t) => {
  const f = await fixture(t);
  const client = await f.client("alice");
  const profile = {
    ...imageProfile,
    capabilities: { ...imageProfile.capabilities, inpaint: true },
  };
  await f.profiles([profile]);
  const detail = data(await call(client, "models", { profile_id: profile.id }));
  assert.deepEqual(detail.controls.mask_selection.options, ["subject", "background"]);
  const { asset } = data(await call(client, "upload", { content_base64: png.toString("base64") }));
  const args = {
    profile_id: profile.id,
    prompts: ["A landscape"],
    reference_asset_ids: [asset.id],
    mask_selection: "background",
  };
  const maskRequests = () => f.requests.filter(({ path }) => path.endsWith("/subject-mask"));
  assert.match(
    texts(await call(client, "generate", { ...args, preview: true })),
    /Mask: background/,
  );
  await failure(client, "generate", { ...args, preview: true, reference_asset_ids: [] });
  await failure(await f.client("bob"), "generate", args);
  assert.equal(maskRequests().length, 0);
  assert.equal(f.submitted.length, 0);

  await generate(client, { ...args, mask_selection: "subject" });
  await generate(client, args);
  assert.deepEqual(
    maskRequests().map(({ path }) => path),
    Array(2).fill(`/reference-assets/${asset.id}/subject-mask`),
  );
  const [subject, background] = await Promise.all(
    f.submitted.map(({ inpaint }) =>
      sharp(Buffer.from(inpaint.mask.split(",")[1], "base64"))
        .raw()
        .toBuffer(),
    ),
  );
  assert.deepEqual(subject, await sharp(png).raw().toBuffer());
  assert.deepEqual(
    background,
    subject.map((channel) => 255 - channel),
  );
});

test("MCP uses an uploaded PNG mask without reading another account's asset", async (t) => {
  const f = await fixture(t);
  const profile = {
    ...imageProfile,
    capabilities: { ...imageProfile.capabilities, inpaint: true },
  };
  await f.profiles([profile]);
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const upload = async (client) =>
    data(await call(client, "upload", { content_base64: png.toString("base64") })).asset.id;
  const reference = await upload(alice);
  const mask = await upload(alice);
  const foreign = await upload(bob);
  const args = {
    profile_id: profile.id,
    prompts: ["A landscape with a white gate"],
    reference_asset_ids: [reference],
    mask_asset_id: mask,
  };
  assert.match(texts(await call(alice, "generate", { ...args, preview: true })), /Mask: asset/);
  await failure(alice, "generate", { ...args, preview: true, mask_asset_id: foreign });
  await failure(alice, "generate", { ...args, mask_selection: "subject" });
  assert.equal(f.submitted.length, 0);
  await generate(alice, args);
  assert.deepEqual(f.submitted[0].inpaint, {
    mask: `data:image/png;base64,${png.toString("base64")}`,
  });
  assert.deepEqual(
    f.submitted[0].referenceAssets.map((ref) => ref.assetId),
    [reference],
  );
  assert.ok(
    f.requests.some(
      ({ method, path }) => method === "GET" && path === `/reference-assets/${mask}/media`,
    ),
  );
  assert.ok(!f.requests.some(({ path }) => path.endsWith("/subject-mask")));
});

test("a requested mask skips an incompatible preferred model while keeping an explicit choice", async (t) => {
  const f = await fixture(t);
  const client = await chat(t, f, "alice", "mask-model-choice");
  const capable = {
    ...imageProfile,
    id: "fixture-inpaint",
    label: "Fixture Inpaint",
    capabilities: { ...imageProfile.capabilities, inpaint: true },
  };
  await f.profiles([imageProfile, capable], { defaults: { image: imageProfile.id } });
  await generate(client);
  const { asset } = data(await call(client, "upload", { content_base64: png.toString("base64") }));
  const input = {
    prompts: ["A snow bank in a quiet field"],
    reference_asset_ids: [asset.id],
    mask_selection: "subject",
  };

  const preview = await call(client, "generate", { ...input, preview: true });
  assert.notEqual(preview.isError, true, texts(preview));
  assert.match(texts(preview), /Fixture Inpaint: A snow bank/);
  await failure(client, "generate", { ...input, preview: true, profile_id: imageProfile.id });
  assert.equal(f.submitted.length, 1);

  const accepted = data(await call(client, "generate", input));
  assert.equal(accepted.profile.id, capable.id);
  assert.ok(f.submitted.at(-1).inpaint?.mask);
});

test("identical uploads sharing an upstream asset id preserve access for both uploading owners", async (t) => {
  const f = await fixture(t);
  f.deduplicateUploads();
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const aliceAsset = data(
    await call(alice, "upload", { content_base64: png.toString("base64") }),
  ).asset;
  const bobAsset = data(
    await call(bob, "upload", { content_base64: png.toString("base64") }),
  ).asset;
  assert.equal(aliceAsset.id, bobAsset.id);
  for (const client of [alice, bob])
    await generate(client, { reference_asset_ids: [aliceAsset.id] });
  assert.equal(f.submitted.length, 2);
  await failure(await f.client("charlie"), "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    reference_asset_ids: [aliceAsset.id],
  });
  assert.equal(f.submitted.length, 2);
});

test(
  "the real server exposes native MCP on its existing port and accepts immediate generation",
  { timeout: 15000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-native-mcp-server-"));
    const worker = await startDemoWorker(dir, { hold: true });
    const envFile = path.join(dir, ".env");
    fs.writeFileSync(envFile, "");
    const here = path.dirname(fileURLToPath(import.meta.url));
    const child = fork(path.join(here, "..", "index.js"), [], {
      cwd: path.resolve(here, "../.."),
      env: {
        PATH: process.env.PATH,
        PORT: "0",
        HOST: "127.0.0.1",
        STUDIO_DATA_DIR: dir,
        STUDIO_ENV_FILE: envFile,
        STUDIO_IMAGE_SEARCH: "0",
        STUDIO_MCP_API_KEY: mediaKey,
        STUDIO_WORKERS: JSON.stringify([
          { id: "demo", url: worker.url, capabilities: ["image", "video"] },
        ]),
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const client = new Client(
      { name: "studio-real-server-fixture", version: "1.0.0" },
      { capabilities: {} },
    );
    t.after(async () => {
      await client.close().catch(() => {});
      const exited =
        child.exitCode === null && child.signalCode === null
          ? new Promise((resolve) => child.once("exit", resolve))
          : null;
      child.kill("SIGTERM");
      await exited;
      await worker.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const started = await new Promise((resolve, reject) => {
      child.once("message", resolve);
      child.once("exit", (code) =>
        reject(new Error(`Fixture Studio server exited before starting (${code}).`)),
      );
      child.once("error", reject);
    });
    const base = started.url.replace("localhost", "127.0.0.1");
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", base), {
        requestInit: {
          headers: { authorization: `Bearer ${mediaKey}`, "x-ai-user-id": "real-server-fixture" },
        },
      }),
    );
    assert.ok((await client.listTools()).tools.some(({ name }) => name === "presets"));
    const profileId = "custom:test-image";
    assert.ok(
      data(await call(client, "models", { kind: "image" })).image.some((line) =>
        line.startsWith(`${profileId} — `),
      ),
    );
    await call(client, "models", { profile_id: profileId });
    const queued = data(
      await call(client, "generate", {
        profile_id: profileId,
        prompts: ["A simple demo landscape"],
        count: 1,
      }),
    );
    assert.equal(queued.status, "queued");
    assert.equal(queued.jobs.length, 1);
    const id = jobId(queued);
    const status = data(await call(client, "status", { job_id: id }));
    assert.ok(["queued", "running", "done"].includes(status.status));
    assert.notEqual((await call(client, "cancel", { job_id: id })).isError, true);
    // Search reads the real gallery route through the loopback.
    assert.ok(Array.isArray(data(await call(client, "search", { query: "" })).results));
    // An upload link's photo becomes an upload, which Search finds as a reference.
    const form = new FormData();
    form.append("image", new Blob([png], { type: "image/png" }), "holiday.png");
    const { link } = data(await call(client, "upload_link"));
    const sent = await fetch(link.replace("localhost", "127.0.0.1"), {
      method: "POST",
      body: form,
    });
    assert.equal(sent.status, 201, await sent.clone().text());
    const [upload] = data(
      await call(client, "search", { query: "holiday", uploads: true }),
    ).results;
    assert.match(upload.reference_asset_id, /^gallery:/);
    assert.equal(upload.name, "holiday.png");

    const exported = data(
      await call(client, "gallery", { action: "export", results: [upload.result] }),
    );
    const download = await fetch(exported.link.replace("localhost", "127.0.0.1"));
    assert.equal(download.status, 200);
    assert.equal(
      Buffer.from(await download.arrayBuffer())
        .subarray(0, 4)
        .toString("hex"),
      "504b0304",
    );
    assert.deepEqual(
      data(await call(client, "gallery", { action: "delete", results: [upload.result] })),
      { deleted: 1, results: [upload.result] },
    );
    assert.deepEqual(data(await call(client, "search", { uploads: true })).results, []);

    // LibreChat connects afresh for each turn and names its conversation: the turns are one session.
    const turn = async (prompt) => {
      const librechat = new Client({ name: "librechat-fixture", version: "1.0.0" });
      t.after(() => librechat.close().catch(() => {}));
      await librechat.connect(
        new StreamableHTTPClientTransport(new URL("/mcp", base), {
          requestInit: {
            headers: {
              authorization: `Bearer ${mediaKey}`,
              "x-ai-user-id": "real-server-fixture",
              "x-studio-conversation-id": "librechat-conversation",
            },
          },
        }),
      );
      const queued = data(
        await call(librechat, "generate", {
          profile_id: profileId,
          prompts: [prompt],
        }),
      );
      return jobId(queued);
    };
    const turns = [await turn("A first turn"), await turn("A second turn")];
    const { jobs } = await (await fetch(new URL("/api/queue", base))).json();
    const sessions = new Set(
      jobs.filter((job) => turns.includes(job.id)).map((job) => job.sessionId),
    );
    assert.equal(sessions.size, 1, "one conversation is one session");
  },
);

test("Models consumes self-contained profile guidance without a runtime prompting inventory", async (t) => {
  const f = await fixture(t);
  const shared = {
    id: "owned-guide",
    summary: "Profile-owned research",
    rules: ["Preserve the subject"],
    patterns: { subject: "Subject first", composition: "Then composition" },
    sources: ["https://example.test/research"],
    reviewed_on: "2026-10-16",
    variant: { id: "distilled", rules: ["Keep the saved steps"] },
  };
  const generateGuide = { ...shared, mode: { id: "generate", example: "A tree in morning light" } };
  const referenceGuide = {
    ...shared,
    mode: { id: "reference", example: "Keep the tree and change its background" },
  };
  await f.profiles([
    {
      ...imageProfile,
      prompting: shared,
      imageModes: {
        generate: { prompting: generateGuide },
        reference: { prompting: referenceGuide },
      },
    },
  ]);
  const client = await f.client();
  const compact = data(await call(client, "models", { kind: "image" }));
  assert.deepEqual(Object.keys(compact), ["image"]);
  assert.equal(JSON.stringify(compact).includes("Subject first"), false);
  const detailed = data(
    await call(client, "models", { profile_id: imageProfile.id, full_guide: true }),
  );
  assert.deepEqual(detailed.prompting, generateGuide);
  assert.deepEqual(detailed.imageModes.reference.prompting, referenceGuide);
  assert.equal(detailed.prompting.modes, undefined);
});

test("profile-owned prompting overrides a stale compatibility inventory", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-native-mcp-owned-guide-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "guides", "prompting.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      families: { flux: { image: "stale-pack" } },
      packs: { "stale-pack": { summary: "Stale fallback guidance", rules: ["Old guidance"] } },
    }),
  );
  const f = await fixture(t, { dataDir: dir });
  const owned = {
    id: "profile-guide",
    summary: "Reviewed profile guidance",
    rules: ["Use the reviewed profile"],
    sources: ["https://example.test/reviewed"],
    reviewed_on: "2026-10-16",
  };
  await f.profiles([{ ...imageProfile, prompting: owned }]);
  const client = await f.client();
  assert.deepEqual(
    data(await call(client, "models", { profile_id: imageProfile.id, full_guide: true })).prompting,
    owned,
  );
});

test(
  "maintained profile guidance reaches the real model API and native MCP without a pack file",
  { timeout: 15000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-profile-mcp-"));
    const guide = {
      id: "owned-api-guide",
      summary: "Describe the subject before its motion",
      rules: ["Preserve the subject identity"],
      patterns: ["Subject, setting, motion"],
      example: "A bird turns its head",
      sources: ["https://example.test/research"],
      reviewed_on: "2026-10-16",
    };
    fs.mkdirSync(path.join(dir, "workflows"));
    fs.writeFileSync(path.join(dir, ".env"), "");
    fs.writeFileSync(
      path.join(dir, "workflows", "owned-guide.json"),
      JSON.stringify({
        graph: {
          1: { class_type: "FixtureImage", inputs: { prompt: "" } },
          2: { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "fixture" } },
        },
        studio: {
          id: "owned-api-guide",
          name: "Owned API Guide",
          kind: "image",
          controls: { prompt: { node: "1", input: "prompt" } },
          prompting: guide,
        },
      }),
    );
    const info = {
      FixtureImage: { input: { required: { prompt: ["STRING"] } }, output: ["IMAGE"] },
      SaveImage: {
        input: { required: { images: ["IMAGE"], filename_prefix: ["STRING"] } },
        output: [],
      },
    };
    for (const name of ["KSampler", "CLIPTextEncode", "VAEDecode"])
      info[name] = { input: { required: {} } };
    let catalogueReads = 0;
    const backend = http.createServer((req, res) => {
      if (req.url === "/object_info") catalogueReads++;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(
          req.url === "/object_info"
            ? info
            : req.url === "/system_stats"
              ? { devices: [] }
              : req.url === "/queue"
                ? { queue_running: [], queue_pending: [] }
                : {},
        ),
      );
    });
    await new Promise((resolve) => backend.listen(0, "127.0.0.1", resolve));
    const child = fork(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "index.js"),
      [],
      {
        env: {
          PATH: process.env.PATH,
          PORT: "0",
          HOST: "127.0.0.1",
          STUDIO_DATA_DIR: dir,
          STUDIO_ENV_FILE: path.join(dir, ".env"),
          STUDIO_MCP_API_KEY: mediaKey,
          STUDIO_WORKERS: JSON.stringify([
            {
              id: "primary",
              url: `http://127.0.0.1:${backend.address().port}`,
              capabilities: ["image", "video", "upscale", "models"],
            },
          ]),
        },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    const client = new Client(
      { name: "owned-profile-fixture", version: "1.0.0" },
      { capabilities: {} },
    );
    t.after(async () => {
      await client.close().catch(() => {});
      const exited =
        child.exitCode === null && child.signalCode === null
          ? new Promise((resolve) => child.once("exit", resolve))
          : null;
      child.kill("SIGTERM");
      await exited;
      backend.closeAllConnections();
      await new Promise((resolve) => backend.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const started = await new Promise((resolve, reject) => {
      child.once("message", resolve);
      child.once("exit", (code) => reject(new Error(`Profile fixture server exited (${code}).`)));
      child.once("error", reject);
    });
    const base = started.url.replace("localhost", "127.0.0.1");
    const models = await (await fetch(new URL("/api/models", base))).json();
    assert.deepEqual(
      models.profiles.find((profile) => profile.id === "custom:owned-api-guide")?.prompting,
      guide,
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", base), {
        requestInit: { headers: { Authorization: `Bearer ${mediaKey}` } },
      }),
    );
    const profile = data(
      await call(client, "models", { profile_id: "custom:owned-api-guide", full_guide: true }),
    );
    assert.deepEqual(profile.prompting, guide);
    const cachedReads = catalogueReads;
    await call(client, "models", { profile_id: "custom:owned-api-guide" });
    await call(client, "models", { profile_id: "custom:owned-api-guide" });
    assert.equal(catalogueReads, cachedReads, "MCP reads reuse backend metadata");
    await fetch(new URL("/api/models", base));
    assert.equal(
      catalogueReads,
      cachedReads + 1,
      "an explicit studio rescan still refreshes metadata",
    );
  },
);

test("MCP preserves tierless configured pixel defaults", async (t) => {
  const f = await fixture(t);
  const client = await f.client("default-sizing");
  for (const size of [2048, 3104]) {
    await f.profiles([
      { ...imageProfile, defaults: { ...imageProfile.defaults, width: size, height: size } },
    ]);
    await generate(client);
    const submitted = f.submitted.at(-1);
    assert.deepEqual([submitted.width, submitted.height], [size, size]);
    assert.equal(submitted.resolutionTier, undefined);
    assert.equal(submitted.autoUpscale, null);
  }
});

test("MCP advertises and submits the provider's own native resolution options", async (t) => {
  const f = await fixture(t);
  const client = await f.client("provider-sizing");
  const profile = {
    ...structuredClone(imageProfile),
    native: { "2k": "yes", "4k": "yes" },
    options: { ...imageProfile.options, resolutions: ["1k", "2k"] },
    defaults: { ...imageProfile.defaults, resolution: "2k" },
  };
  await f.profiles([profile]);
  const detail = data(await call(client, "models", { profile_id: profile.id }));
  assert.deepEqual(detail.controls.resolution, { options: ["1K", "2K"], default: "2K" });
  await generate(client, { resolution: "2K" });
  assert.equal(f.submitted[0].resolution, "2k");
  assert.equal(f.submitted[0].autoUpscale, null);
  const unsupported = await call(client, "generate", {
    kind: "image",
    prompts: ["An egg"],
    resolution: "4K",
  });
  assert.equal(unsupported.isError, true);
  assert.equal(f.submitted.length, 1);
});

test("Generate previews and saves fresh comparison options with exact seeds, sizes and LoRA stacks", async (t) => {
  const f = await fixture(t);
  const client = await f.client("fresh-compare");
  const profile = {
    ...structuredClone(imageProfile),
    options: { ...imageProfile.options, resolutions: ["1k", "2k"] },
    defaults: { ...imageProfile.defaults, resolution: "1k" },
  };
  await f.profiles([profile]);
  const args = {
    profile_id: profile.id,
    prompts: ["A lantern at a tram stop"],
    axis: "Settings",
    title: "Lantern Outside the Tram Stop",
    options: [
      { label: "Clean", resolution: "1K", loras: {} },
      {
        label: "Mixed",
        seed: 0,
        resolution: "2K",
        loras: { "fixture-effect": 0.5, "fixture-unknown": 0.4 },
      },
    ],
  };
  await failure(client, "generate", {
    ...args,
    options: [args.options[0], { ...args.options[1], resolution: "4K" }],
  });
  assert.equal(f.submitted.length, 0);
  const preview = data(await call(client, "generate", { ...args, preview: true }));
  assert.equal(f.submitted.length, 0);
  assert.equal(preview.options[1].seed, 0);
  const reply = data(await call(client, "generate", args));
  assert.ok(comparisonOf(f, reply.compare));
  assert.deepEqual(
    f.submitted.map(({ seed, resolution }) => [String(seed), resolution]),
    [
      [String(preview.options[0].seed), "1k"],
      ["0", "2k"],
    ],
  );
  assert.deepEqual(f.submitted[0].loras, []);
  assert.deepEqual(
    f.submitted[1].loras.map(({ name, strength }) => [name, strength]),
    [
      ["fixture-effect.safetensors", 0.5],
      ["fixture-unknown.safetensors", 0.4],
    ],
  );
  const comparison = f.requests.findLast(
    ({ method, path }) => method === "POST" && path === "/comparisons",
  );
  assert.deepEqual(comparison.body.labels, ["A · Clean", "B · Mixed"]);
  assert.equal(comparison.body.title, args.title);
});

test("MCP advertises native sizing and submits tiled 2K with an explicit reference role", async (t) => {
  const f = await fixture(t);
  const client = await f.client("native-sizing");
  const profile = {
    ...imageProfile,
    aspectPolicy: "reference",
    family: "flux3",
    native: { "2k": "yes" },
    constraints: {
      ...imageProfile.constraints,
      width: { min: 64, max: 4096, step: 8 },
      height: { min: 64, max: 4096, step: 8 },
    },
  };
  await f.profiles([profile]);
  const detail = data(await call(client, "models", { profile_id: profile.id }));
  assert.deepEqual(detail.native, { "2k": "yes" });
  assert.deepEqual(detail.controls.resolution.options, ["1K", "2K"]);
  const uploaded = data(
    await call(client, "upload", {
      content_base64: png.toString("base64"),
      filename: "reference.png",
    }),
  );
  const assetId = uploaded.asset?.id || uploaded.id;
  await generate(client, {
    aspect: "16:9",
    reference_asset_ids: [assetId],
    reference_role: "reference",
    resolution: "2K",
  });
  assert.equal(f.submitted[0].referenceRole, "reference");
  assert.equal(f.submitted[0].tiledDecode, true);
  assert.equal(f.submitted[0].autoUpscale, null);
  assert.deepEqual([f.submitted[0].width, f.submitted[0].height], [2048, 1152]);
  // An edit is framed by its reference, as the composer frames it: the 64×48 reference's 4:3 at
  // the profile's pixel count, whatever size the call asked for.
  await generate(client, {
    aspect: "16:9",
    reference_asset_ids: [assetId],
    reference_role: "edit",
  });
  assert.equal(f.submitted[1].referenceRole, "edit");
  assert.deepEqual([f.submitted[1].width, f.submitted[1].height], [728, 544]);
  assert.equal(f.submitted[1].tiledDecode, undefined);
  await failure(client, "generate", {
    profile_id: profile.id,
    prompts: ["A scene"],
    reference_role: "reference",
  });
  await f.profiles([imageProfile]);
  await failure(client, "generate", {
    profile_id: profile.id,
    prompts: ["A scene"],
    reference_asset_ids: [assetId],
    reference_role: "reference",
  });
  assert.equal(f.submitted.length, 2);
});

test("Generate returns per-conversation refs with result links that tools accept in place of job IDs", async (t) => {
  const f = await fixture(t);
  const conversation = async (user, id) => {
    const client = new Client(
      { name: "studio-ref-fixture", version: "1.0.0" },
      { capabilities: {} },
    );
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${f.base}/mcp`), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${mediaKey}`,
            "x-ai-user-id": user,
            ...(id ? { "x-studio-conversation-id": id } : {}),
          },
        },
      }),
    );
    return client;
  };
  const first = await conversation("alice", "conversation-a");
  const queued = await generate(first, { prompts: ["A landscape", "A lake"] });
  assert.deepEqual(
    queued.jobs.map((job) => job.ref),
    ["#1", "#2"],
  );
  for (const job of queued.jobs)
    assert.match(job.link, /^https:\/\/studio\.example\.test\/mcp\/results\/[A-Za-z0-9]{10}$/);
  assert.deepEqual(
    (await generate(first)).jobs.map((job) => job.ref),
    ["#3"],
  );
  // Numbers are the account's, as Studio shows them: another conversation carries on, and takes
  // the first conversation's numbers too.
  const second = await conversation("alice", "conversation-b");
  assert.deepEqual(
    (await generate(second)).jobs.map((job) => job.ref),
    ["#4"],
  );
  assert.equal(data(await call(second, "status", { job_id: "#1" })).job_id, queued.jobs[0].job_id);
  assert.deepEqual(
    (await generate(await conversation("alice"))).jobs.map((job) => job.ref),
    ["#5"],
  );

  const [, secondJob] = queued.jobs;
  for (const reference of ["#2", "# 2", "2"]) {
    const status = data(await call(first, "status", { job_id: reference }));
    assert.equal(status.job_id, secondJob.job_id);
    assert.equal(status.ref, "#2");
  }
  await failure(first, "status", { job_id: "#9" });
  // Older chats' own "result N" still names the Nth result of that chat, beside the account's #N.
  for (const reference of ["result 2", "Result 2", "r2"])
    assert.equal(data(await call(first, "status", { job_id: reference })).job_id, secondJob.job_id);
  assert.equal(
    data(await call(second, "status", { job_id: "result 1" })).job_id,
    f.submitted[3].clientJobId,
  );
  await failure(second, "status", { job_id: "result 9" });
  // Bob's conversation with the same identifier cannot reach Alice's numbers.
  await failure(await conversation("bob", "conversation-a"), "status", { job_id: "#1" });

  // A job's link opens its page, which offers it in Studio's viewer among its chat's results.
  const page = localLink(f, secondJob.link);
  assert.equal(
    await studioLink(f, secondJob.link),
    "https://studio.example.test/images/2?chat=conversation-a",
  );
  // A job's link has no preview, and an unknown id opens nothing.
  assert.equal((await fetch(`${page}.jpg`)).status, 404);
  const unknown = await fetch(page.replace(/[A-Za-z0-9]{10}$/, "AAAAAAAAAA"));
  assert.equal(unknown.status, 404);
  assert.match(await unknown.text(), /<h1>Result Unavailable<\/h1>/);
});

test("a conversation keeps its LoRAs off and count where a later generate leaves them out", async (t) => {
  const f = await fixture(t);
  const conversation = async (id) => {
    const client = new Client({ name: "studio-choices-fixture", version: "1.0.0" });
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${f.base}/mcp`), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${mediaKey}`,
            "x-ai-user-id": "alice",
            "x-studio-conversation-id": id,
          },
        },
      }),
    );
    return client;
  };
  const first = await conversation("conversation-a");
  const ask = (client, args) =>
    call(client, "generate", {
      profile_id: imageProfile.id,
      prompts: ["A lake", "A pier"],
      ...args,
    });
  await ask(first, { count: 2, loras: [] });
  const later = await ask(first, {});
  assert.match(texts(later), /Kept from earlier: no LoRAs, 2 each\./);
  assert.deepEqual(
    f.submitted.slice(-2).map((body) => [body.count, body.loras?.length || 0]),
    [
      [2, 0],
      [2, 0],
    ],
  );
  await ask(await conversation("conversation-b"), {});
  assert.equal(f.submitted.at(-1).count, 1);
  // Confirming a preview keeps its reference without inheriting its count.
  const third = await conversation("conversation-c");
  const { asset } = data(await call(third, "upload", { content_base64: png.toString("base64") }));
  const preview = await ask(third, { count: 5, preview: true, reference_asset_ids: [asset.id] });
  assert.match(texts(preview), new RegExp(`References: ${asset.id}\\.`));
  const confirmed = await ask(third, {});
  assert.match(texts(confirmed), /Kept from earlier: references/);
  assert.deepEqual(
    f.submitted.at(-1).referenceAssets.map((item) => item.assetId),
    [asset.id],
  );
  assert.notEqual(f.submitted.at(-1).count, 5);
  const clear = { reference_asset_ids: [] };
  await failure(third, "generate", { ...clear, preview: true, prompts: ["Same as above"] });
  assert.match(texts(await ask(third, { preview: true })), /Kept from earlier: references/);
  f.failAfter(f.submitted.length);
  assert.equal((await ask(third, clear)).isError, true);
  f.failAfter(Infinity);
  assert.match(texts(await ask(third, { preview: true })), /Kept from earlier: references/);
  await ask(third, { reference_asset_ids: [] });
  assert.deepEqual(f.submitted.at(-1).referenceAssets, []);
  // A bare number could be an attachment's place, so a result reference needs its #.
  const bare = await ask(third, { reference_asset_ids: ["1"] });
  assert.equal(bare.isError, true);
  assert.match(texts(bare), /ambiguous: pass #1/);
  // A preview already says when a reference is no image Studio knows for the chat.
  const unknown = await ask(third, { preview: true, reference_asset_ids: ["made-up"] });
  assert.match(texts(unknown), /"made-up" isn't an image Studio knows/);
});

test("a chat accepts an explicit batch larger than a number mentioned in the request", async (t) => {
  const f = await fixture(t);
  const client = await chat(t, f, "alice", "batch-size-chat", "batch-size-turn");
  const request = "Generate three images for each of these scenes.";
  const first = await call(client, "generate", {
    request,
    prompts: ["A garden in rain", "A lighthouse in fog"],
    count: 3,
  });
  assert.equal(data(first).accepted, 6);
  assert.match(texts(first), /Queue any further requested batches, then share the links/);
  const next = await call(client, "generate", {
    request,
    prompts: ["A market under lanterns"],
    count: 3,
  });
  assert.equal(data(next).accepted, 3);
  assert.deepEqual(
    f.submitted.map(({ count }) => count),
    [3, 3, 3],
  );
});

test("a chat can queue related variants and changed settings across batches in one turn", async (t) => {
  const f = await fixture(t, { generateDedupeMs: 60_000 });
  const client = await chat(t, f, "alice", "conversation-a", "turn-1");
  const base =
    "A brass telescope on a striped tripod beneath a stone arch at a hilltop observatory";
  const front = "seen from the front";
  const side = "seen from the side";
  const ask = (prompts, seed = 3) =>
    call(client, "generate", {
      profile_id: imageProfile.id,
      base,
      prompts,
      seed,
      count: 1,
      request: "Make four images of the observatory, changing the camera or seed.",
    });
  const firstPrompts = [front, "seen from directly above"];
  const first = data(await ask(firstPrompts));
  assert.equal(first.accepted, 2);
  // Transport retries share the original acknowledgement without creating any more jobs.
  assert.deepEqual(data(await ask(firstPrompts)).jobs, first.jobs);
  assert.equal(f.submitted.length, 2);
  assert.equal(data(await ask([side])).accepted, 1);
  assert.equal(data(await ask([front], 9)).accepted, 1);
  assert.deepEqual(
    f.submitted.map(({ prompt, seed }) => [prompt, seed]),
    [
      [`${base}, ${front}`, "3"],
      [`${base}, seen from directly above`, "4"],
      [`${base}, ${side}`, "3"],
      [`${base}, ${front}`, "9"],
    ],
  );
});

test("parallel batches in one chat turn require the latest request", async (t) => {
  const f = await fixture(t);
  const client = await chat(t, f, "alice", "road-chat", "road-turn");
  const run = (prompts) =>
    call(client, "generate", { request: "Make three images", prompts, count: 1 });
  const missing = await call(client, "generate", { prompts: ["A country road"], count: 1 });
  assert.equal(missing.isError, true);
  assert.match(texts(missing), /latest message as request/);
  assert.equal(f.submitted.length, 0);
  const batches = await Promise.all([
    run(["A gravel trail", "A city avenue"]),
    run(["A forest path", "A railway crossing"]),
  ]);
  assert.deepEqual(
    batches.map((reply) => data(reply).accepted),
    [2, 2],
  );
  assert.equal(f.submitted.length, 4);
});

test("a chat uses the model newly named in the request and remembers only accepted choices", async (t) => {
  const f = await fixture(t);
  await f.profiles(tieredCatalogue(), { defaults: { image: "qwen-quality" } });
  const client = await chat(t, f, "alice", "model-choice");
  const ask = (args = {}) =>
    call(client, "generate", { prompts: ["A portrait by the window"], ...args });
  assert.deepEqual(
    [data(await ask({ tier: "quality" })).profile].map(({ id, chosen }) => [id, chosen]),
    [["qwen-quality", "studio"]],
  );
  const switched = await ask({ request: "Use fast Qwen" });
  assert.deepEqual(
    [data(switched).profile.id, data(switched).profile.chosen],
    ["qwen-fast", "request"],
  );
  assert.doesNotMatch(texts(switched), /Kept from earlier: quality/);
  const followUp = await ask();
  assert.deepEqual(
    [data(followUp).profile.id, data(followUp).profile.chosen],
    ["qwen-fast", "chat"],
  );
  assert.match(texts(followUp), /Kept from earlier: Qwen-Image Turbo/);
  f.failAfter(f.submitted.length);
  assert.equal((await ask({ profile_id: "krea-turbo" })).isError, true);
  f.failAfter(Infinity);
  assert.equal(data(await ask()).profile.id, "qwen-fast");
});

test("a chat's prior cloud run does not choose cloud for a later generic request", async (t) => {
  const f = await fixture(t);
  const cloud = cloudVideo("grok-quality", "Grok Imagine · Quality");
  await f.profiles([localFirstFrame, cloud], { defaults: { video: localFirstFrame.id } });
  const client = await chat(t, f, "alice", "model-choice");
  const ask = (args = {}) =>
    call(client, "generate", { kind: "video", prompts: ["A boat crosses a quiet lake"], ...args });
  assert.equal(data(await ask({ request: "Use Grok", profile_id: cloud.id })).profile.id, cloud.id);
  assert.equal(data(await ask()).profile.id, localFirstFrame.id);
});

test("a chat picks a profile that takes its photo when the remembered profile can't", async (t) => {
  const f = await fixture(t);
  const textOnly = { ...imageProfile, id: "text-only", label: "Text Only", mediaInputs: [] };
  await f.profiles([textOnly, imageProfile], { defaults: { image: textOnly.id } });
  const client = await chat(t, f, "alice", "conversation-a");
  await generate(client, { profile_id: textOnly.id });
  const { asset } = data(await call(client, "upload", { content_base64: png.toString("base64") }));

  data(
    await call(client, "generate", {
      prompts: ["A portrait in a garden"],
      count: 1,
      reference_asset_ids: [asset.id],
    }),
  );
  assert.equal(f.submitted.at(-1).profileId, imageProfile.id);
  assert.deepEqual(f.submitted.at(-1).referenceAssets, [{ slot: "reference", assetId: asset.id }]);
});

test("a client without a conversation header gets its MCP session's own results; the header still wins", async (t) => {
  const f = await fixture(t);
  const connect = async (id) => {
    const client = new Client({ name: "studio-session-fixture", version: "1.0.0" });
    t.after(() => client.close());
    const transport = new StreamableHTTPClientTransport(new URL(`${f.base}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${mediaKey}`,
          "x-ai-user-id": "alice",
          ...(id ? { "x-studio-conversation-id": id } : {}),
        },
      },
    });
    await client.connect(transport);
    assert.ok(transport.sessionId, "initialize hands out a session id");
    return client;
  };
  const handover = async (client) =>
    texts(await call(client, "handover", { summary: "Carry on." }));
  // Two chats like a Grok connector's: no header, each with its own session; numbers are the account's.
  const [first, second] = [await connect(), await connect()];
  const queued = await generate(first);
  const one = jobId(queued);
  assert.deepEqual(
    queued.jobs.map((job) => job.ref),
    ["#1"],
  );
  assert.deepEqual(
    (await generate(first)).jobs.map((job) => job.ref),
    ["#2"],
  );
  const other = await call(second, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A lake"],
    count: 1,
  });
  const two = jobId(data(other));
  assert.deepEqual(
    data(other).jobs.map((job) => job.ref),
    ["#3"],
  );
  assert.equal(data(await call(first, "status", { job_id: "#1" })).job_id, one);
  assert.equal(data(await call(second, "status", { job_id: "#3" })).job_id, two);
  assert.match(await handover(first), new RegExp(one));
  assert.doesNotMatch(await handover(first), new RegExp(two));
  assert.doesNotMatch(await handover(second), new RegExp(one));
  // Each chat's All Results link opens only that chat's results; a chat without a conversation
  // header opens the account's gallery.
  const allLink = async (reply) => {
    const [, link] = /\[(?:Gallery Images|Chat Images)\]\((https?:\/\/[^)]+)\)/.exec(texts(reply));
    return studioLink(f, link);
  };
  assert.equal(await allLink(other), "https://studio.example.test/images");
  // LibreChat's conversation header scopes by itself, whatever session carries it.
  const [left, right] = [await connect("conversation-x"), await connect("conversation-x")];
  assert.deepEqual(
    (await generate(left)).jobs.map((job) => job.ref),
    ["#4"],
  );
  assert.deepEqual(
    (await generate(right)).jobs.map((job) => job.ref),
    ["#5"],
  );
  assert.equal(
    await allLink(
      await call(right, "generate", {
        profile_id: imageProfile.id,
        prompts: ["A field"],
        count: 1,
      }),
    ),
    "https://studio.example.test/images?chat=conversation-x",
  );
});
test("the Result wait ends promptly when the client cancels or disconnects, without cancelling the generation", async (t) => {
  const f = await fixture(t);
  const lookups = () => f.requests.filter((request) => request.path.startsWith("/jobs/")).length;
  const settled = async () => {
    // The cancellation reaches the server as its own request; let it land before measuring.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const before = lookups();
    await new Promise((resolve) => setTimeout(resolve, 4500));
    return lookups() - before;
  };
  const client = await f.client();
  const id = jobId(await generate(client));
  const controller = new AbortController();
  const waiting = client.callTool(
    { name: "result", arguments: { job_id: id, wait_seconds: 20 } },
    undefined,
    { signal: controller.signal, timeout: 60000 },
  );
  // Abort once the wait has started polling, however long submission took.
  await new Promise((resolve) => once(() => lookups() >= 1, resolve));
  controller.abort();
  await assert.rejects(waiting);
  assert.equal(await settled(), 0, "a cancelled wait stops polling");

  const disconnecting = await f.client();
  const second = disconnecting
    .callTool({ name: "result", arguments: { job_id: id, wait_seconds: 20 } }, undefined, {
      timeout: 60000,
    })
    .catch((error) => error);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await disconnecting.close();
  await second;
  assert.equal(await settled(), 0, "a disconnect stops polling");
  assert.equal(f.jobs.get(id).status, "running");
  assert.equal(
    f.requests.some((request) => request.path.endsWith("/cancel")),
    false,
  );
});

test("Models counts a profile's LoRAs without listing them and details only the LoRAs looked up", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const detail = data(await call(client, "models", { profile_id: imageProfile.id }));
  // No infrastructure or other-architecture LoRAs, and no list to pick from unless the user asks.
  assert.equal(detail.loras, undefined);
  assert.equal(detail.loras_total, 2);
  const full = {
    name: "fixture-effect",
    title: "Glow Effect",
    description: "Adds a soft neon glow.",
    trigger_words: ["glowfx"],
    strength: { recommended: 0.8, min: 0.2, max: 1.2 },
    trained_for: "FLUX.1",
    source_url: "https://civitai.example.test/models/1",
  };
  // A lookup answers only the LoRA question, with full details.
  assert.deepEqual(
    data(await call(client, "models", { profile_id: imageProfile.id, lora_query: "glowfx" })),
    { id: imageProfile.id, loras: [full], loras_total: 2 },
  );
  // Without a model, one lookup searches every ready profile and says which take each LoRA.
  const across = data(
    await call(client, "models", { lora_names: ["Fixture Effect", "fixture-glow"] }),
  );
  assert.deepEqual(across.loras, [{ ...full, profiles: [imageProfile.id] }]);
  assert.deepEqual(across.missing, ["fixture-glow"]);
  assert.deepEqual(
    data(await call(client, "models", { lora_query: "glowfx" })).loras.map((lora) => lora.name),
    ["fixture-effect"],
  );
  assert.deepEqual(
    data(
      await call(client, "models", {
        profile_id: imageProfile.id,
        lora_names: ["Fixture Effect", "fixture-unknown.safetensors"],
      }),
    ).loras.map((lora) => [lora.name, lora.compatibility]),
    [
      ["fixture-effect", undefined],
      ["fixture-unknown", "unverified"],
    ],
  );
  assert.deepEqual(
    data(
      await call(client, "models", { profile_id: imageProfile.id, lora_names: ["fixture-glow"] }),
    ).missing,
    [{ name: "fixture-glow", closest: ["fixture-effect", "fixture-unknown"] }],
  );
  // "lora" asks for LoRAs in general, so it lists them; a lookup that matches none says how many there are.
  const general = data(await call(client, "models", { lora_query: "lora" }));
  assert.deepEqual(general.loras, ["fixture-effect [glowfx]", "fixture-unknown (unverified)"]);
  assert.equal(general.pages, 1);
  const none = data(await call(client, "models", { lora_query: "watercolour" }));
  assert.deepEqual(none.loras, []);
  assert.match(none.loras_note, /No LoRA matches "watercolour", but \d+ are installed/);
  // A tier the deployment doesn't have is refused with the current list, not by the client's schema.
  const tier = await call(client, "models", { tier: "ultra" });
  assert.equal(tier.isError, true);
  assert.match(tier.content[0].text, /tier: Use one of quality, standard, fast, turbo/);

  await f.profiles([
    {
      ...imageProfile,
      capabilities: { ...imageProfile.capabilities, negativePrompt: false },
      constraints: {
        ...imageProfile.constraints,
        steps: { min: 4, max: 4 },
        cfg: { min: 1, max: 1 },
      },
      defaults: { ...imageProfile.defaults, steps: 4, cfg: 1 },
    },
  ]);
  const fixed = data(await call(client, "models", { profile_id: imageProfile.id }));
  for (const key of ["steps", "cfg", "negative_prompt"])
    assert.equal(fixed.controls[key], undefined, key);
  for (const key of ["steps", "cfg"]) assert.equal(fixed.defaults[key], undefined, key);
  // A control the profile fixes runs at its own value, and the reply says what was left out.
  for (const [field, value, pattern] of [
    ["steps", 20, /steps was left out: It is fixed at 4\./],
    ["cfg", 3, /cfg was left out: It is fixed at 1\./],
    ["negative_prompt", "Blur", /negative_prompt was left out: .*no negative prompt input/],
  ]) {
    const result = await call(client, "generate", {
      profile_id: imageProfile.id,
      prompts: ["A tree"],
      [field]: value,
    });
    assert.match(result.content[0].text, pattern);
    assert.deepEqual(
      [f.submitted.at(-1).steps, f.submitted.at(-1).cfg, f.submitted.at(-1).negative],
      [4, 1, undefined],
    );
  }
  await generate(client, { steps: 4 });
  assert.equal(f.submitted.length, 4, "a value equal to the fixed one is accepted");
  const refused = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["refuse with reason"],
    count: 1,
  });
  assert.match(
    refused.content[0].text,
    /Studio refused the request: Fixture LoRA supports strength 0\.2 to 1\.2\./,
  );
});

test("Generate takes LoRA names alone, fills the recommended strength and refuses unusable names in one line", async (t) => {
  const f = await fixture(t);
  await f.profiles(
    [
      structuredClone(imageProfile),
      {
        ...structuredClone(imageProfile),
        id: "fixture-sdxl",
        family: "sdxl",
        label: "Fixture SDXL",
      },
      structuredClone(videoProfile),
    ],
    { defaults: { image: imageProfile.id, video: videoProfile.id } },
  );
  const client = await f.client();
  await generate(client, {
    loras: [{ name: "Fixture Effect" }, { name: "fixture-unknown", strength: 0.4 }],
  });
  assert.deepEqual(f.submitted.at(-1).loras, [
    { name: "fixture-effect.safetensors", strength: 0.8, enabled: true },
    { name: "fixture-unknown.safetensors", strength: 0.4, enabled: true },
  ]);
  // A LoRA for another family without an equivalent here is left out, and the reply says so.
  const left = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    loras: [{ name: "fixture-other" }],
  });
  assert.match(
    texts(left),
    /Left out fixture-other: it is for SDXL and Fixture Image has no equivalent\./,
  );
  assert.deepEqual(f.submitted.at(-1).loras, []);
  for (const [name, message] of [
    ["fixture-turbo", "fixture-turbo is applied by Studio itself; leave it out of loras."],
    [
      "glow-effect",
      "No LoRA named glow-effect for Fixture Image. Closest: fixture-effect. Call models with lora_query to look one up.",
    ],
  ]) {
    const refused = await call(client, "generate", {
      profile_id: imageProfile.id,
      prompts: ["A tree"],
      loras: [{ name }],
    });
    assert.equal(refused.isError, true);
    assert.equal(refused.content[0].text, message);
  }
  // Without a profile_id, a named LoRA picks a profile that can use it.
  const chosen = data(
    await call(client, "generate", {
      kind: "image",
      prompts: ["A tree"],
      count: 1,
      loras: [{ name: "fixture-other" }],
    }),
  );
  assert.equal(chosen.profile.id, "fixture-sdxl");
  assert.deepEqual(f.submitted.at(-1).loras, [
    { name: "fixture-other.safetensors", strength: 1, enabled: true },
  ]);
  const nowhere = await call(client, "generate", {
    kind: "image",
    prompts: ["A tree"],
    loras: [{ name: "unheard-of" }],
  });
  assert.equal(
    nowhere.content[0].text,
    "No LoRA named unheard-of for Fixture Image. Call models with lora_query to look one up.",
  );
  assert.equal(f.submitted.length, 3);
});

test("A set's prompts spread LoRA strengths left to Studio within their range, keeping the caller's", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const prompts = ["A tree", "A fox", "A pond", "A hill"];
  const strengths = () =>
    f.submitted
      .splice(0)
      .map((body) => body.loras.map(({ name, strength }) => `${name.split(".")[0]} ${strength}`));
  await generate(client, {
    prompts,
    loras: [{ name: "fixture-effect" }, { name: "fixture-unknown", strength: 0.4 }],
  });
  assert.deepEqual(strengths(), [
    ["fixture-effect 0.8", "fixture-unknown 0.4"],
    ["fixture-effect 0.5", "fixture-unknown 0.4"],
    ["fixture-effect 1", "fixture-unknown 0.4"],
    ["fixture-effect 0.8", "fixture-unknown 0.4"],
  ]);
  // Account taste does not change the strengths; the fourth leaves the last free LoRA out.
  f.app.get("/api/taste", (_req, res) =>
    res.json({ loraScores: [{ name: "fixture-effect.safetensors", strength: 1, score: 2 }] }),
  );
  await generate(client, {
    prompts,
    loras: [{ name: "fixture-effect" }, { name: "fixture-unknown" }],
  });
  assert.deepEqual(strengths(), [
    ["fixture-effect 0.8", "fixture-unknown 1"],
    ["fixture-effect 0.5", "fixture-unknown 0.85"],
    ["fixture-effect 1", "fixture-unknown 1.15"],
    ["fixture-effect 0.8"],
  ]);
});

test("negative prompts reach the submission only where they take effect", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const cfgOne = { ...imageProfile, defaults: { ...imageProfile.defaults, cfg: 1 } };
  await f.profiles([cfgOne]);
  const advertised = data(await call(client, "models", { profile_id: imageProfile.id })).controls
    .negative_prompt;
  assert.match(advertised.note, /cfg 1/);
  const ignored = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    negative_prompt: "Blur",
  });
  assert.match(
    ignored.content[0].text,
    /negative_prompt was left out: it has no effect at cfg 1\. Next time set cfg above 1/,
  );
  assert.equal(f.submitted[0].negative, undefined);
  await generate(client, { negative_prompt: "Blur", cfg: 4 });
  assert.deepEqual([f.submitted[1].negative, f.submitted[1].cfg], ["Blur", 4]);
  // A guidance-distilled profile locked at cfg 1 says why it left the negative out.
  await f.profiles([
    { ...cfgOne, constraints: { ...imageProfile.constraints, cfg: { min: 1, max: 1 } } },
  ]);
  const distilled = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A tree"],
    negative_prompt: "Blur",
  });
  assert.match(distilled.content[0].text, /runs at cfg 1 \(guidance-distilled\)/);
  assert.equal(f.submitted[2].negative, undefined);
});

test("prompts run as sent with LoRAs, and a guide's recommended negative fills in unless the caller gives one", async (t) => {
  const f = await fixture(t);
  const saved = loraInfo["fixture-unknown.safetensors"];
  loraInfo["fixture-unknown.safetensors"] = {
    families: [],
    base: "",
    triggers: ["inkstyle"],
    note: "Put the trigger first.",
    tags: ["ink wash", "lighthouse", "monochrome"],
    negative: "colour bleed",
  };
  t.after(() => {
    loraInfo["fixture-unknown.safetensors"] = saved;
  });
  const guided = (effect) => ({
    ...structuredClone(imageProfile),
    defaults: { ...imageProfile.defaults, cfg: 4 },
    prompting: {
      id: "neg-guide",
      summary: "Natural language.",
      negative: {
        effect,
        ...(effect === "none" ? {} : { default: "blurry, low quality" }),
        notes: "Short.",
      },
    },
  });
  await f.profiles([guided("recommended")]);
  const client = await f.client();
  await call(client, "models", { profile_id: imageProfile.id });
  const loras = [{ name: "fixture-effect" }, { name: "fixture-unknown" }];
  // The prompt runs as sent; the guide's negative plus the LoRA's fills in.
  await call(client, "generate", {
    profile_id: imageProfile.id,
    request: "A lighthouse at dusk in ink",
    prompts: ["A lighthouse at dusk in ink"],
    loras,
  });
  assert.equal(f.submitted.at(-1).prompt, "A lighthouse at dusk in ink");
  assert.equal(f.submitted.at(-1).negative, "blurry, low quality, colour bleed");
  // The caller's own negative wins.
  await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A lighthouse at dusk"],
    negative_prompt: "people",
    loras,
  });
  assert.deepEqual(
    [f.submitted.at(-1).prompt, f.submitted.at(-1).negative],
    ["A lighthouse at dusk", "people"],
  );
  await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["glowfx, a lighthouse"],
    loras,
  });
  assert.equal(f.submitted.at(-1).prompt, "glowfx, a lighthouse");
  // Nothing fills at cfg 1, nor where the guide calls a negative optional.
  await call(client, "generate", { profile_id: imageProfile.id, prompts: ["A tree"], cfg: 1 });
  assert.equal(f.submitted.at(-1).negative, undefined);
  await f.profiles([guided("optional")]);
  await call(client, "generate", { profile_id: imageProfile.id, prompts: ["A tree"] });
  assert.equal(f.submitted.at(-1).negative, undefined);
  // "none": Models never suggests one, and none is written.
  await f.profiles([guided("none")]);
  assert.equal(
    data(await call(client, "models", { profile_id: imageProfile.id })).controls.negative_prompt,
    undefined,
  );
  await call(client, "generate", { profile_id: imageProfile.id, prompts: ["A tree"] });
  assert.equal(f.submitted.at(-1).negative, undefined);
});

test("an account token reads LoRA metadata with the account's own credential", async (t) => {
  const token = "account-mcp-token-for-lora-fixture";
  const account = {
    userId: "stable-account-loras",
    role: "user",
    authenticated: true,
    generationProfiles: [imageProfile.id],
    features: {},
  };
  const f = await fixture(t, {
    enabled: false,
    accountMode: true,
    authenticateAccountToken: (value) => (value === token ? account : null),
  });
  await generate(await f.client("", token));
  assert.equal(
    f.requests.find((request) => request.path === "/loras/info")?.authorization,
    `Bearer ${token}`,
  );
});

const tiered = (id, label, extra = {}, steps = imageProfile.defaults.steps) => ({
  ...structuredClone(imageProfile),
  id,
  label,
  defaults: { ...imageProfile.defaults, steps },
  prompting: {
    id: `${id}-guide`,
    summary: "Guide summary",
    rules: ["A long rule the compact outputs must not repeat"],
  },
  ...extra,
});
const tieredCatalogue = () => [
  tiered("qwen-quality", "Qwen-Image · Quality · 40 Steps", { family: "qwen" }, 40),
  tiered("qwen-fast", "Qwen-Image Turbo · Fast · 8 Steps", { family: "qwen" }),
  tiered("krea-fast", "Krea 2 Turbo · Fast · 8 Steps", { family: "krea" }),
  tiered("krea-turbo", "Krea 2 Turbo · Super Fast · 2 Steps", { family: "krea" }, 2),
  tiered(
    "edit-turbo",
    "Edit · Super Fast · 4 Steps",
    {
      family: "edit",
      mediaInputs: [{ id: "reference", kind: "image", min: 1, max: 1, required: true }],
    },
    4,
  ),
  {
    ...structuredClone(videoProfile),
    label: "Video · Quality · 20 Steps",
    defaults: { ...videoProfile.defaults, steps: 20 },
  },
];

test("Models filters by tier and lists only each profile's id and label by kind", async (t) => {
  const f = await fixture(t);
  await f.profiles(tieredCatalogue(), {
    defaults: { image: "qwen-quality", video: videoProfile.id },
  });
  const client = await f.client();
  const ids = (result) =>
    Object.fromEntries(
      Object.entries(data(result)).map(([kind, lines]) => [
        kind,
        lines.map((line) => line.split(" — ")[0]),
      ]),
    );
  // turbo and fast list both speed tiers, the named one first: "turbo flux 3" usually means a distilled Fast profile.
  assert.deepEqual(data(await call(client, "models", { kind: "image", tier: "turbo" })), {
    image: [
      "krea-turbo — Krea 2 Turbo · Super Fast · 2 Steps",
      "edit-turbo — Edit · Super Fast · 4 Steps",
      "qwen-fast — Qwen-Image Turbo · Fast · 8 Steps",
      "krea-fast — Krea 2 Turbo · Fast · 8 Steps",
    ],
  });
  assert.deepEqual(ids(await call(client, "models", { kind: "image", tier: "fast" })), {
    image: ["qwen-fast", "krea-fast", "krea-turbo", "edit-turbo"],
  });
  // No profile is labelled Standard here, so standard falls back to Quality.
  assert.deepEqual(ids(await call(client, "models", { kind: "all", tier: "standard" })), {
    image: ["qwen-quality"],
    video: [videoProfile.id],
  });
  const all = await call(client, "models", { kind: "image" });
  assert.equal(all.content[0].text.includes("A long rule"), false);
  assert.equal(data(await call(client, "models", { profile_id: "krea-turbo" })).tier, "turbo");
});

test("Generate with kind and tier needs no Models call, picks the default profile for the tier and stays lean", async (t) => {
  const f = await fixture(t);
  await f.profiles(tieredCatalogue(), {
    defaults: { image: "qwen-quality", video: videoProfile.id },
  });
  const client = await f.client();
  const fast = await call(client, "generate", {
    kind: "image",
    tier: "fast",
    prompts: ["An egg"],
    count: 1,
  });
  const result = data(fast);
  // Same family as the deployment default wins; its guide comes once, compact.
  assert.deepEqual(result.profile, {
    id: "qwen-fast",
    label: "Qwen-Image Turbo · Fast · 8 Steps",
    tier: "fast",
    chosen: "studio",
  });
  assert.deepEqual(Object.keys(result.jobs[0]), ["job_id", "ref", "link"]);
  assert.equal(guideOf(fast), "Guide summary A long rule the compact outputs must not repeat");
  assert.equal(
    fast.content[0].text.includes("A long rule"),
    false,
    "the guide follows the reply in its own block",
  );
  assert.equal(f.submitted[0].profileId, "qwen-fast");
  assert.equal(
    f.requests.some((request) => request.path === "/loras/info"),
    false,
  );
  // A reference-only profile is skipped without references.
  assert.equal(
    data(await call(client, "generate", { tier: "turbo", prompts: ["An egg"], count: 1 })).profile
      .id,
    "krea-turbo",
  );
  assert.equal(
    data(await call(client, "generate", { kind: "image", prompts: ["An egg"], count: 1 })).profile
      .id,
    "qwen-quality",
    "an omitted tier keeps the configured profile",
  );
  assert.equal(
    data(
      await call(client, "generate", {
        kind: "video",
        tier: "quality",
        prompts: ["A wave"],
        count: 1,
      }),
    ).profile.id,
    videoProfile.id,
  );
  // A follow-up with the chosen profile_id does not repeat its guide.
  assert.equal(
    guideOf(
      await call(client, "generate", {
        profile_id: "qwen-fast",
        prompts: ["Another egg"],
        count: 1,
      }),
    ),
    undefined,
  );
  const missing = await call(client, "generate", {
    kind: "video",
    tier: "turbo",
    prompts: ["A wave"],
  });
  assert.equal(missing.isError, true);
  assert.match(
    missing.content[0].text,
    /No ready video profile in the turbo tier.*Available video tiers: quality, standard\./,
  );
  assert.equal(f.submitted.length, 5);
});

test("tier-based Generate chooses only profiles the account may use", async (t) => {
  const tokens = {
    "restricted-account-token-long-enough-for-the-fixture": "restricted",
    "full-account-token-that-is-long-enough-for-fixture": "full",
  };
  const accounts = Object.fromEntries(
    Object.entries(tokens).map(([token, userId]) => [
      token,
      { userId, role: "user", authenticated: true, generationProfiles: [], features: {} },
    ]),
  );
  const f = await fixture(t, {
    enabled: false,
    accountMode: true,
    authenticateAccountToken: (value) => accounts[value] || null,
  });
  const restricted = ["qwen-fast", "krea-fast"];
  await f.profiles(tieredCatalogue(), {
    defaults: { image: "qwen-quality", video: videoProfile.id },
    visibleTo: (authorization, profile) =>
      !String(authorization).includes("restricted") || restricted.includes(profile.id),
  });
  const limited = await f.client("", Object.keys(tokens)[0]);
  // The deployment default is not visible to this account, so another permitted profile is chosen.
  assert.equal(
    data(await call(limited, "generate", { kind: "image", prompts: ["An egg"], count: 1 })).profile
      .id,
    "qwen-fast",
  );
  const ids = (result) =>
    Object.fromEntries(
      Object.entries(data(result)).map(([kind, lines]) => [
        kind,
        lines.map((line) => line.split(" — ")[0]),
      ]),
    );
  assert.deepEqual(ids(await call(limited, "models", { kind: "image", tier: "turbo" })), {
    image: ["qwen-fast", "krea-fast"],
  });
  // Without a Super Fast profile, turbo falls back to Fast; a tier with neither still names what is available.
  assert.equal(
    data(
      await call(limited, "generate", {
        kind: "image",
        tier: "turbo",
        prompts: ["An egg"],
        count: 1,
      }),
    ).profile.id,
    "qwen-fast",
  );
  const refused = await call(limited, "generate", {
    kind: "image",
    tier: "quality",
    prompts: ["An egg"],
  });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /Available image tiers: fast, turbo\./);
  await failure(limited, "generate", { profile_id: "edit-turbo", prompts: ["An egg"] });
  const full = await f.client("", Object.keys(tokens)[1]);
  assert.equal(
    data(
      await call(full, "generate", { kind: "image", tier: "turbo", prompts: ["An egg"], count: 1 }),
    ).profile.id,
    "krea-turbo",
  );
  assert.deepEqual(
    f.submitted.map((body) => body.profileId),
    ["qwen-fast", "qwen-fast", "krea-turbo"],
  );
});

test("Result returns recorded feedback and markdown, never a settings record", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const queued = data(await generate(client)).jobs[0];
  const id = queued.job_id;
  const pending = await call(client, "result", {
    job_id: id,
    wait_seconds: 0,
  });
  assert.equal(pending.content.length, 1);
  assert.deepEqual(pending.structuredContent, {
    job_id: id,
    ref: "#1",
    link: queued.link,
    status: "running",
  });
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=lean.png" }],
  });
  const lean = await call(client, "result", {
    job_id: id,
    wait_seconds: 0,
  });
  assert.equal(lean.content.length, 1);
  assert.match(
    lean.content[0].text,
    /^#1 is ready\. .+\n\n\[Open in Studio\]\([^)]+\) .*\n\n\*\*#1\*\* · Fixture Image\n\[!\[#1\]\([^)]+\.jpg\)\]\([^)]+\)$/,
  );
  const { links, outputs, ...details } = lean.structuredContent;
  assert.deepEqual(details, { job_id: id, ref: "#1", link: queued.link, status: "done" });
  assert.match(links.gallery, /\/mcp\/results\/[A-Za-z0-9]{10}$/);
  const [{ link, ...feedback }] = outputs;
  assert.match(link, /\/mcp\/results\/[A-Za-z0-9]{10}$/);
  assert.deepEqual(feedback, { ref: "#1", job_id: id, output_index: 0, rating: "unrated" });
});

test("a finished video notification names its result and profile beside View Video", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(data(await call(client, "generate", { kind: "video", prompts: ["A wave"] })));
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=wave.mp4" }],
  });
  const result = await call(client, "result", {
    job_id: "#1",
    wait_seconds: 0,
  });
  assert.match(
    result.content[0].text,
    /\n\n\*\*#1\*\* · Fixture Video · \[View Video\]\(https:\/\/studio\.example\.test\/mcp\/results\/[A-Za-z0-9]{10}\)$/,
  );
});

test("Generate returns at once with each set's ETA", async (t) => {
  // A five-minute video returns its link and ETA at once.
  const slow = await fixture(t, { jobEtaMs: 5 * 60_000 });
  let started = performance.now();
  const video = await call(await slow.client(), "generate", { kind: "video", prompts: ["A wave"] });
  assert.ok(performance.now() - started < 1500);
  assert.equal(data(video).status, "queued");
  assert.equal(data(video).eta_seconds, 300);
  assert.match(texts(video), /^Queued on Fixture Video, ready in about 5 min\. /);
  assert.match(texts(video), /Share the links/i);
  // Three 12 s images: the first job's end time, then two more runs by the set's estimate, outlast 30 s.
  const f = await fixture(t, { jobEtaMs: 12_000 });
  await f.profiles(guidedCatalogue());
  const client = await f.client();
  started = performance.now();
  const three = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["One", "Two", "Three"],
  });
  assert.ok(performance.now() - started < 1500);
  assert.equal(data(three).eta_seconds, 36);
  assert.match(texts(three), /^Queued on Fixture Image, ready in about 35 s\. /);
  // Several models: each set follows the one before it.
  const sets = await call(client, "generate", {
    prompts: ["A nest"],
    profile_ids: [imageProfile.id, "Other Image"],
  });
  assert.deepEqual(
    data(sets).sets.map((set) => set.eta_seconds),
    [12, 24],
  );
  assert.match(texts(sets), /^Fixture Image: \[#4\]\([^)]+\) \(about 10 s\)$/m);
  assert.match(texts(sets), /^Other Image: \[#5\]\([^)]+\) \(about 25 s\)$/m);
});

const finish = (f, extension = "png") => {
  for (const job of f.jobs.values())
    if (job.status !== "done")
      Object.assign(job, {
        status: "done",
        outputs: [{ url: `/comfy/view?filename=${job.id}.${extension}` }],
      });
};

test("Reuse leaves out a saved LoRA made for another model family and says so", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  data(
    await call(client, "generate", {
      kind: "image",
      prompts: ["A heron"],
      count: 1,
      loras: [{ name: "fixture-effect.safetensors", strength: 0.6 }],
    }),
  );
  // A result made before Studio refused other-family LoRAs can carry one in its saved settings.
  f.submitted[0].loras.push({ name: "fixture-other.safetensors", strength: 0.5, enabled: true });
  finish(f);
  const again = await call(client, "reuse", { job_id: "#1" });
  assert.equal(again.isError, undefined);
  assert.match(
    texts(again),
    /Left out a LoRA made for another model \(Fixture Other\); tell the user\./,
  );
  assert.deepEqual(f.submitted[1].loras, [
    { name: "fixture-effect.safetensors", strength: 0.6, enabled: true },
  ]);
});

test("Status gives a result's full prompt, which generate and reuse don't echo", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const prompt = `A heron ${"standing in still water ".repeat(12)}at dawn`;
  const queued = await call(client, "generate", { kind: "image", prompts: [prompt], count: 1 });
  assert.doesNotMatch(texts(queued), /A heron/);
  finish(f);
  assert.equal(data(await call(client, "status", { job_id: "#1" })).prompt, prompt);
  assert.doesNotMatch(texts(await call(client, "reuse", { job_id: "#1" })), /A heron/);
});

test("Reuse runs a result again with its profile and settings, a new seed and an optional prompt, without Models", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const first = data(
    await call(client, "generate", {
      kind: "image",
      prompts: ["A heron"],
      count: 1,
      cfg: 4,
      sampler: "dpmpp_2m",
      seed: 7,
      negative_prompt: "blur",
      loras: [{ name: "fixture-effect.safetensors", strength: 0.6 }],
    }),
  );
  finish(f);
  const models = () => f.requests.filter((request) => request.path === "/models").length;
  const before = models();
  const again = data(await call(client, "reuse", { job_id: "#1" }));
  assert.equal(again.status, "queued");
  // Reuse runs the result's own model, so nothing new chose it.
  const { chosen, ...profile } = first.profile;
  assert.deepEqual([again.profile, chosen], [profile, "studio"]);
  assert.deepEqual(
    again.jobs.map((job) => job.ref),
    ["#2"],
  );
  const [original, rerun] = f.submitted;
  for (const key of [
    "profileId",
    "prompt",
    "width",
    "height",
    "cfg",
    "sampler",
    "negative",
    "loras",
  ])
    assert.deepEqual(rerun[key], original[key], key);
  assert.equal(original.seed, "7");
  assert.equal(rerun.seed, "", "a new seed");
  const tweaked = data(
    await call(client, "reuse", {
      job_id: "#1",
      prompt: "A heron at dusk",
      count: 2,
    }),
  );
  assert.equal(tweaked.jobs.length, 1);
  // The new prompt goes as written; /api/generate adds the LoRA's trigger.
  assert.deepEqual(
    f.submitted.slice(2).map((body) => [body.prompt, body.cfg, body.count]),
    [["A heron at dusk", 4, 2]],
  );
  assert.ok(
    models() - before <= 1,
    "reads the cached catalogue at most once and needs no Models call",
  );
  // mode reference returns a reference asset for Generate, and a rerun keeps a result's references.
  // Arguments a reference doesn't use are named back, not refused.
  const extras = data(
    await call(client, "reuse", { job_id: "#1", mode: "reference", request: "bluer" }),
  );
  assert.equal(extras.asset.galleryItemId, `${first.jobs[0].job_id}-0`);
  assert.match(extras.note, /^Ignored request: mode reference takes only job_id and output_index/);
  const { asset, note } = data(await call(client, "reuse", { job_id: "#1", mode: "reference" }));
  assert.equal(asset.id, extras.asset.id);
  assert.equal(asset.galleryItemId, extras.asset.galleryItemId);
  assert.equal(note, undefined);
  const edit = data(
    await call(client, "generate", {
      kind: "image",
      prompts: ["Make it blue"],
      count: 1,
      reference_asset_ids: [asset.id],
    }),
  );
  finish(f);
  data(await call(client, "reuse", { job_id: edit.jobs[0].ref }));
  assert.deepEqual(f.submitted.at(-1).referenceAssets, [{ slot: "reference", assetId: asset.id }]);
});

test("Reuse animates an image from its first frame with the default first-frame video profile", async (t) => {
  // The account ticked two Animate modifiers; Studio offers it only one of them.
  let preferences = { animateModifiers: ["handheld", "withdrawn"] };
  const f = await fixture(t, {
    accountPreferences: () => preferences,
  });
  f.app.get("/api/assistant", (_req, res) =>
    res.json({ available: true, modifiers: [{ id: "handheld", label: "Handheld" }] }),
  );
  const frame = [
    {
      id: "reference",
      kind: "image",
      label: "Optional First Frame",
      min: 0,
      max: 1,
      required: false,
    },
  ];
  const video = (id, label, extra = {}) => ({
    ...structuredClone(videoProfile),
    id,
    label,
    mediaInputs: frame,
    aspectPolicy: "reference",
    constraints: {
      width: { min: 256, max: 2048, step: 32 },
      height: { min: 256, max: 2048, step: 32 },
      frames: { min: 17, max: 161, step: 8 },
    },
    defaults: { width: 1344, height: 768, count: 1, steps: 8, fps: 16 },
    ...extra,
  });
  await f.profiles(
    [
      structuredClone(imageProfile),
      {
        ...structuredClone(videoProfile),
        id: "text-video",
        label: "Text Video · Quality",
        defaults: { ...videoProfile.defaults, steps: 30 },
      },
      video("ref-fast", "H3 Ref · Fast · 8 Steps", {
        mediaInputs: [{ ...frame[0], label: "Reference Image" }],
      }),
      video("fl-quality", "H3 FL · Quality · 20 Steps", {
        defaults: { width: 1344, height: 768, count: 1, steps: 20, fps: 16 },
      }),
      video("fl-fast", "H3 FL · Fast · 8 Steps", {
        capabilities: { ...videoProfile.capabilities, sound: true },
      }),
    ],
    { defaults: { image: imageProfile.id, video: "text-video" } },
  );
  const client = await f.client();
  data(await call(client, "generate", { kind: "image", prompts: ["A heron"], count: 1 }));
  finish(f);
  const animated = data(
    await call(client, "reuse", {
      job_id: "#1",
      mode: "animate",
      prompt: "The heron takes flight",
    }),
  );
  assert.equal(animated.status, "queued", "videos do not wait by default");
  assert.deepEqual(animated.profile, {
    id: "fl-fast",
    label: "H3 FL · Fast · 8 Steps",
    tier: "fast",
  });
  const body = f.submitted.at(-1);
  assert.equal(body.kind, "video");
  assert.equal(body.prompt, "The heron takes flight");
  assert.equal(body.referenceAssets.length, 1);
  assert.equal(body.referenceAssets[0].slot, "reference");
  assert.ok(
    f.assets.has(body.referenceAssets[0].assetId),
    "the image was uploaded as the first frame",
  );
  // The 64×48 fixture image sets a 4:3 frame at the profile's 1344×768 pixel count, on its 32-pixel grid.
  assert.deepEqual([body.width, body.height], [1184, 864]);
  data(await call(client, "reuse", { job_id: "#1", mode: "animate", tier: "quality" }));
  assert.equal(f.submitted.at(-1).profileId, "fl-quality");
  assert.equal(f.submitted.at(-1).prompt, "A heron", "the image prompt by default");
  // A video extends from its last frame; a theme has the queue item write the motion prompt.
  finish(f, "mp4");
  data(await call(client, "reuse", { job_id: "#2", mode: "animate", theme: "cinematic" }));
  const extended = f.submitted.at(-1);
  assert.equal(extended.kind, "video");
  assert.match(extended.referenceAssets[0].assetId, /^fixture-frame-.+-0-last$/);
  assert.deepEqual(extended.writing, {
    kind: "animate",
    theme: "cinematic",
    instruction: "",
    source: "The heron takes flight",
    extend: true,
    modifiers: ["handheld"],
  });
  // mode extend continues a video on its own model; length is seconds on the profile's frame grid.
  data(
    await call(client, "reuse", {
      job_id: "#3",
      mode: "extend",
      prompt: "It lands",
      length: 5,
    }),
  );
  const longer = f.submitted.at(-1);
  assert.deepEqual(
    [longer.profileId, longer.frames, longer.prompt],
    ["fl-quality", 81, "It lands"],
  );
  assert.match(longer.referenceAssets[0].assetId, /^fixture-frame-.+-0-last$/);
  for (const [args, error] of [
    [{ job_id: "#3", mode: "extend", length: 30 }, /makes 1.1 s to 10.1 s/],
    [{ job_id: "#1", mode: "extend" }, /mode extend continues a video/],
    [{ job_id: "#1", length: 5 }, /length is for mode animate or extend/],
  ])
    assert.match(texts(await call(client, "reuse", args)), error);
  // Generate takes a video's length in seconds and its Sound switch, as the composer does.
  data(
    await call(client, "generate", {
      profile_id: "fl-fast",
      prompts: ["A heron lands"],
      length: 5,
      sound: false,
    }),
  );
  assert.deepEqual([f.submitted.at(-1).frames, f.submitted.at(-1).sound], [81, false]);
  for (const [args, error] of [
    [{ profile_id: "fl-fast", prompts: ["A heron"], length: 30 }, /makes 1.1 s to 10.1 s/],
    [{ kind: "image", prompts: ["A heron"], length: 5 }, /length is for video models/],
    // A preview refuses what its run would.
    [
      { profile_id: "fl-quality", prompts: ["A heron"], sound: false, preview: true },
      /sound cannot be adjusted for H3 FL · Quality/,
    ],
  ])
    assert.match(texts(await call(client, "generate", args)), error);
  // The account's saved Animate model and length, and Recreate count, fill what a call leaves out
  // where they fit: a length is brought within the model's limits, an unknown model is passed over.
  preferences = {
    actionSettings: { "animate-length": 30, "animate-profile": "fl-quality", "recreate-count": 3 },
  };
  data(await call(client, "reuse", { job_id: "#1", mode: "animate", prompt: "It takes off" }));
  assert.deepEqual([f.submitted.at(-1).profileId, f.submitted.at(-1).frames], ["fl-quality", 161]);
  preferences = { actionSettings: { "animate-length": 0.5, "animate-profile": "gone" } };
  data(await call(client, "reuse", { job_id: "#1", mode: "animate", prompt: "It takes off" }));
  assert.deepEqual([f.submitted.at(-1).profileId, f.submitted.at(-1).frames], ["fl-fast", 17]);
  preferences = { actionSettings: { "recreate-count": 3 } };
  data(await call(client, "reuse", { job_id: "#1" }));
  assert.equal(f.submitted.at(-1).count, 3);
  data(await call(client, "reuse", { job_id: "#1", count: 1 }));
  assert.equal(f.submitted.at(-1).count, 1);
  preferences = {};
  // Another tier needs a profile in it.
  const otherTier = await call(client, "reuse", {
    job_id: "#1",
    tier: "quality",
  });
  assert.equal(otherTier.isError, true);
  assert.match(texts(otherTier), /No ready image profile in the quality tier/);
});

test("Reuse follow-ups respect ownership", async (t) => {
  const f = await fixture(t);
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const id = jobId(
    data(await call(alice, "generate", { kind: "image", prompts: ["A heron"], count: 1 })),
  );
  finish(f);
  const submitted = f.submitted.length;
  for (const mode of ["again", "animate", "reference"])
    await failure(bob, "reuse", { job_id: id, mode });
  assert.equal(f.submitted.length, submitted);
});

test("Search lists owned Gallery collections and follows their pagination", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    enabled: false,
    authenticateAccountToken: (value) =>
      value === userToken ? plainAccount : value === adminToken ? adminAccount : null,
  });
  const alice = await f.client("", userToken);
  const bob = await f.client("", adminToken);
  const first = { id: "coast & tide", title: "Coastal Study", subject: "Tide Pools", count: 2 };
  const second = { id: "inland", title: "Inland Walk", count: 1 };
  f.app.get("/api/gallery/collections", (req, res) => {
    if (f.owner(req) !== `Bearer ${userToken}`)
      return res.json({ collections: [], total: 0, nextOffset: null });
    res.json({
      collections: req.query.offset ? [second] : [first],
      total: 3,
      nextOffset: req.query.offset ? null : 1,
    });
  });
  const args = {
    group: "sets",
    kind: "video",
    query: "coast",
    limit: 1,
    sort: "most",
    liked: true,
    viewed: "viewed",
    after: "2026-11-01",
    before: "2026-11-29",
  };
  const page = data(await call(alice, "search", args));
  const { link } = page.collections[0];
  assert.deepEqual(ownership(f.dataDir).link(localLink(f, link).split("/").at(-1)).gallery, {
    kind: "video",
    set: "coast & tide",
  });
  assert.deepEqual(page, {
    collections: [{ ...first, link }],
    result_count: 3,
    cursor: "1",
  });
  assert.deepEqual(f.requests.findLast(({ path }) => path === "/gallery/collections").query, {
    type: "video",
    group: "sets",
    q: "coast",
    limit: "1",
    sort: "most",
    rating: "liked",
    viewed: "viewed",
    since: "2026-11-01",
    before: "2026-11-29T23:59:59.999Z",
  });
  const next = data(await call(alice, "search", { ...args, cursor: page.cursor }));
  assert.equal(next.collections[0].id, second.id);
  assert.equal(next.cursor, undefined);
  assert.deepEqual(data(await call(bob, "search", { group: "chats" })).collections, []);
  await failure(alice, "search", { group: "sets", uploads: true });
});

test("Search finds the account's own finished work through the gallery search, and its refs work with Reuse and Review", async (t) => {
  const f = await fixture(t);
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const heron = jobId(
    data(await call(alice, "generate", { kind: "image", prompts: ["A red heron"], count: 1 })),
  );
  const fox = jobId(
    data(await call(bob, "generate", { kind: "image", prompts: ["A red fox"], count: 1 })),
  );
  finish(f);
  // Work made in Studio itself, which no MCP call has named yet, and a run still going.
  f.jobs.set("studio-lantern", {
    id: "studio-lantern",
    status: "done",
    kind: "image",
    title: "Red Lantern",
    caption: { text: "A red paper lantern glowing at night." },
    outputs: [
      { url: "/comfy/view?filename=lantern-0.png" },
      { url: "/comfy/view?filename=lantern-1.png" },
    ],
    settings: { prompt: "A red paper lantern at night", profileId: imageProfile.id },
  });
  f.jobs.set("studio-waves", {
    id: "studio-waves",
    status: "done",
    kind: "video",
    rating: "liked",
    outputs: [{ url: "/comfy/view?filename=waves.mp4" }],
    caption: { tags: ["sea", "dusk"] },
    settings: {
      prompt: "Red waves rolling in",
      profileId: videoProfile.id,
      modelName: "fixture-video.safetensors",
      loras: [
        { name: "styles/fixture-effect.safetensors", strength: 0.8 },
        { name: "zero-strength.safetensors", strength: 0 },
      ],
    },
  });
  f.jobs.set("studio-kite", { id: "studio-kite", status: "running", kind: "image", outputs: [] });
  const search = async (client, args) => {
    const result = await call(client, "search", args);
    return { result, hits: data(result).results.map((hit) => [hit.job_id, hit.output_index]) };
  };
  const { result, hits } = await search(alice, { query: "red" });
  // The gallery's own search runs it, finished outputs only; another MCP account's job stays out.
  assert.deepEqual(f.requests.findLast((request) => request.path === "/gallery").query, {
    q: "red",
    includeFailed: "0",
    limit: "8",
  });
  assert.deepEqual(hits, [
    ["studio-waves", 0],
    ["studio-lantern", 0],
    ["studio-lantern", 1],
    [heron, 0],
  ]);
  assert.match(texts(result), /^4 of 6 matches, newest first\./);
  assert.equal(
    data(result).results.find(({ job_id }) => job_id === "studio-lantern")?.caption,
    "A red paper lantern glowing at night.",
  );
  assert.match(
    texts(result),
    /- \[#5\]\(https:\/\/studio\.example\.test\/mcp\/results\/[A-Za-z0-9]{10}\) · user feedback: unrated · Red Lantern · Fixture Image$/m,
  );
  assert.match(texts(result), /\[#1\]\([^)]+\) · .*A red heron/);
  // The images come as one contact sheet, drawn when opened.
  const sheet = /!\[Matching images in order\]\(([^)]+\.jpg)\)/.exec(texts(result))[1];
  const picture = await fetch(localLink(f, sheet));
  assert.equal(picture.status, 200);
  assert.equal(picture.headers.get("content-type"), "image/jpeg");
  assert.deepEqual((await search(alice, { query: "red", kind: "video" })).hits, [
    ["studio-waves", 0],
  ]);
  await search(alice, { viewed: "unviewed" });
  assert.equal(
    f.requests.findLast((request) => request.path === "/gallery").query.viewed,
    "unviewed",
  );
  await search(alice, { origin: "chat" });
  assert.equal(f.requests.findLast(({ path }) => path === "/gallery").query.origin, "chat");
  await call(alice, "search", { origin: "other", summary: true });
  assert.equal(f.requests.findLast(({ path }) => path === "/gallery").query.origin, "other");
  await failure(alice, "search", { origin: "dream", group: "chats" });
  const oldest = await search(alice, { sort: "oldest" });
  assert.equal(f.requests.findLast(({ path }) => path === "/gallery").query.sort, "oldest");
  assert.match(texts(oldest.result), /matches, oldest first/);
  // Find Similar ranks by likeness to one of the caller's images, by its gallery item.
  const alike = await search(alice, { similar: "#1", strictness: "close" });
  const { similar, strictness } = f.requests.findLast(({ path }) => path === "/gallery").query;
  assert.deepEqual([typeof similar, strictness], ["string", "close"]);
  assert.match(texts(alike.result), /matches, most alike first/);
  await failure(alice, "search", { similar: "#1", sort: "oldest" });
  await failure(alice, "search", { strictness: "close" });
  await search(alice, { sort: "liked" });
  assert.equal(f.requests.findLast(({ path }) => path === "/gallery").query.sort, "liked");
  await failure(alice, "search", { sort: "most" });
  await failure(alice, "search", { sort: "liked", group: "chats" });
  const liked = await search(alice, { liked: true, model: "wan", aspect: "landscape" });
  // Likes and the gallery's filters pass through, and a liked hit says so.
  assert.deepEqual(f.requests.findLast((request) => request.path === "/gallery").query, {
    q: "",
    includeFailed: "0",
    limit: "8",
    rating: "liked",
    model: "wan",
    aspect: "landscape",
  });
  assert.deepEqual(liked.hits, [["studio-waves", 0]]);
  assert.match(texts(liked.result), /\) ♥/);
  // Dates are whole days, and Studio's cursor passes whatever its length.
  const cursor = "v2|".padEnd(600, "x");
  await failure(alice, "search", { before: "2026-02-30" });
  await failure(alice, "search", { after: "2026-13-01" });
  await search(alice, { query: "red", before: "2026-11-10", after: "2026-11-01", cursor });
  assert.deepEqual(f.requests.findLast((request) => request.path === "/gallery").query, {
    q: "red",
    includeFailed: "0",
    limit: "8",
    before: "2026-11-10T23:59:59.999Z",
    since: "2026-11-01",
    cursor,
  });
  // A page says how many match and how to get the next, reading past unfinished work.
  const page = await search(alice, { query: "red", limit: 3 });
  assert.match(texts(page.result), /^3 of 6 matches, newest first; pass cursor "4" for more\./);
  assert.deepEqual(
    (await search(alice, { query: "red", limit: 3, cursor: data(page.result).cursor })).hits,
    [[heron, 0]],
  );
  // A summary reads every match for what they share.
  const summary = await call(alice, "search", { liked: true, summary: true });
  assert.match(
    texts(summary),
    /^1 liked results\. Profiles: Fixture Video \(1\)\. LoRAs: Fixture Effect \(1\)\. Subjects: dusk \(1\), sea \(1\)\.$/,
  );
  assert.equal((await call(alice, "search", { liked: true, disliked: true })).isError, true);
  assert.deepEqual((await search(alice, { query: "paper lantern", limit: 1 })).hits, [
    ["studio-lantern", 0],
  ]);
  assert.match(texts(await call(alice, "search", { query: "otter" })), /Nothing in the gallery/);
  // Numbers stay the same across searches and name one output each, like a Generate's.
  assert.equal((await call(alice, "review", { job_id: "#5" })).isError, undefined);
  assert.equal(f.downloads?.at?.(-1)?.index ?? 1, 1);
  const before = f.submitted.length;
  data(await call(alice, "reuse", { job_id: "#4", prompt: "A blue paper lantern at night" }));
  assert.equal(f.submitted.length, before + 1);
  assert.equal(f.submitted.at(-1).prompt, "A blue paper lantern at night");
  // Bob sees his own work; what Alice's search found is hers now.
  assert.deepEqual((await search(bob, { query: "red" })).hits, [[fox, 0]]);
  await failure(bob, "review", { job_id: "studio-lantern" });
});

test("Search passes Gallery Review filters, total and a stable Variety cursor", async (t) => {
  const f = await fixture(t);
  const client = await f.client("alice");
  await call(client, "generate", {
    kind: "image",
    prompts: ["Red lantern", "Rail lamp"],
    count: 1,
  });
  finish(f);
  const args = { review: "unrated", sort: "variety", comparison: "compared", limit: 1 };
  const page = data(await call(client, "search", args));
  const query = () => f.requests.findLast(({ path }) => path === "/gallery").query;
  assert.equal(page.remaining, 2);
  assert.equal(page.results.length, 1);
  assert.ok(page.cursor);
  assert.match(page.review_seed, /^[\w-]+$/);
  assert.deepEqual(query(), {
    q: "",
    includeFailed: "0",
    limit: "1",
    type: "image",
    viewed: "unviewed",
    unreviewed: "1",
    unrated: "1",
    reviewSeed: page.review_seed,
    comparison: "compared",
    sort: "variety",
  });
  await failure(client, "search", { ...args, cursor: page.cursor });
  const next = data(
    await call(client, "search", { ...args, cursor: page.cursor, review_seed: page.review_seed }),
  );
  assert.notEqual(next.results[0].ref, page.results[0].ref);
  assert.equal(query().reviewSeed, page.review_seed);
  const empty = data(
    await call(client, "search", { review: "all", viewed: "all", query: "no-match", tag: "Night" }),
  );
  assert.equal(empty.remaining, 0);
  assert.equal(query().viewed, undefined);
  assert.equal(query().unrated, undefined);
  assert.equal(query().tag, "Night");
  await call(client, "search", { comparison: "standalone", size: "1024x1024" });
  assert.equal(query().comparison, "standalone");
  assert.equal(query().size, "1024x1024");
  assert.equal(query().unreviewed, undefined);
});

test("Search with uploads finds only the caller's uploads, an UploadLink adds one once, and Generate takes their references", async (t) => {
  const account = (userId) => ({
    userId,
    role: "user",
    authenticated: true,
    generationProfiles: [imageProfile.id],
    features: {},
  });
  const f = await fixture(t, {
    accountMode: true,
    authenticateGatewayIdentity: (user) => account(`${user}-account`),
  });
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  // An image Alice uploaded in Studio itself, and one Bob sent through Upload.
  f.assets.set("studio-asset", { id: "studio-asset", source: "upload" });
  f.uploads.push({
    id: "upload-studio",
    assetId: "studio-asset",
    owner: "alice-account",
    uploaded: true,
    status: "done",
    type: "image",
    filename: "beach-photo.jpg",
    createdAt: "2026-11-02T10:00:00.000Z",
  });
  await call(bob, "upload", { content_base64: png.toString("base64") });
  const search = async (client, args = {}) =>
    data(await call(client, "search", { query: "", uploads: true, ...args })).results.map(
      (hit) => hit.reference_asset_id,
    );
  assert.deepEqual(await search(alice), ["studio-asset"]);
  assert.equal(f.requests.findLast((request) => request.path === "/gallery").query.uploads, "1");
  assert.deepEqual(await search(alice, { query: "beach" }), ["studio-asset"]);
  assert.deepEqual(await search(alice, { query: "otter" }), []);
  const [bobs] = await search(bob);
  assert.ok(bobs && bobs !== "studio-asset");
  // The reference reaches Alice's job; Bob can't use hers.
  await failure(bob, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A beach"],
    reference_asset_ids: ["studio-asset"],
  });
  await generate(alice, { reference_asset_ids: ["studio-asset"] });
  assert.deepEqual(f.submitted.at(-1).referenceAssets, [
    { slot: "reference", assetId: "studio-asset" },
  ]);

  // UploadLink: a sealed page that takes one image for its owner without a Studio sign-in.
  const linked = await call(alice, "upload_link");
  assert.match(texts(linked), /Ask the user to open this link and upload the photo they attached/);
  const { link, reference_asset_id: reference } = data(linked);
  // Its reference is refused until the image arrives.
  await failure(alice, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A beach"],
    reference_asset_ids: [reference],
  });
  assert.match(link, /^https:\/\/studio\.example\.test\/mcp\/results\/upload\/u2\./);
  const page = localLink(f, link);
  const opened = await fetch(page);
  assert.equal(opened.status, 200);
  assert.match(await opened.text(), /<input type="file" name="image"/);
  // The tag's second-to-last character always changes; its last one only carries padding bits.
  const tampered = page.slice(0, -2) + (page.at(-2) === "A" ? "B" : "A") + page.at(-1);
  assert.equal((await fetch(tampered)).status, 404);
  const post = (url, content, type = "image/png") => {
    const form = new FormData();
    form.append("image", new Blob([content], { type }), "photo.png");
    return fetch(url, { method: "POST", body: form });
  };
  const refused = await post(page, Buffer.from("not an image"), "text/plain");
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), /That isn&#39;t a PNG, JPEG or WebP image\.<\/p><form/);
  const sent = await post(page, png);
  assert.equal(sent.status, 201);
  assert.match(await sent.text(), /Uploaded — go back to the chat\./);
  assert.equal(
    f.requests.findLast((request) => request.path === "/reference-assets/upload").account,
    "alice-account",
  );
  // Used once, the link is closed.
  assert.equal((await post(page, png)).status, 404);
  assert.match(await (await fetch(page)).text(), /has been used or has expired/);
  // The link's reference is the new upload, which Generate takes directly and Bob can't use.
  const found = await search(alice);
  assert.equal(found.length, 2);
  assert.equal(found[1], "studio-asset");
  await generate(alice, { reference_asset_ids: [reference] });
  assert.equal(f.submitted.at(-1).referenceAssets[0].assetId, found[0]);
  await failure(bob, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A beach"],
    reference_asset_ids: [reference],
  });
  assert.deepEqual(await search(bob), [bobs]);
  // A link ends after 15 minutes.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const late = localLink(f, data(await call(alice, "upload_link")).link);
  t.mock.timers.tick(15 * 60 * 1000 + 1);
  assert.equal((await fetch(late)).status, 404);
  t.mock.timers.reset();
});

// Provider-backed cloud video, shaped like the studio's Grok profiles: an optional image animates the scene.
const cloudVideo = (id, label) => ({
  ...structuredClone(videoProfile),
  id,
  label,
  family: "grok",
  model: "",
  workflow: `custom:${id}`,
  aspectPolicy: "manual",
  capabilities: { lora: false, startImage: true, imageToImage: true },
  defaults: { width: 1280, height: 720, count: 2, duration: 8 },
  options: {},
  mediaInputs: [
    { id: "reference", kind: "image", label: "Reference Image", min: 0, max: 1, required: false },
  ],
  imageModes: {
    generate: { capabilities: { lora: false } },
    reference: { capabilities: { lora: false, startImage: true, imageToImage: true } },
  },
});
const localFirstFrame = {
  ...structuredClone(videoProfile),
  id: "fl-fast",
  label: "H3 FL · Fast · 8 Steps",
  defaults: { ...videoProfile.defaults, steps: 8 },
  mediaInputs: [
    {
      id: "reference",
      kind: "image",
      label: "Optional First Frame",
      min: 0,
      max: 1,
      required: false,
    },
  ],
};
const videoCatalogue = (local = true) => [
  structuredClone(imageProfile),
  ...(local
    ? [
        {
          ...structuredClone(videoProfile),
          label: "Video · Quality · 20 Steps",
          defaults: { ...videoProfile.defaults, steps: 20 },
        },
        structuredClone(localFirstFrame),
      ]
    : []),
  cloudVideo("cloud-video", "Cloud Video 1.5 · Cloud"),
  {
    ...cloudVideo("cloud-video-fast", "Cloud Video · Fast · Cloud"),
    defaults: { width: 1280, height: 720, count: 2, duration: 8, steps: 8 },
  },
];

test("MCP lists and submits cloud video resolutions from the selected model", async (t) => {
  const f = await fixture(t);
  const profile = cloudVideo("cloud-video", "Cloud Video 1.5");
  profile.defaults.resolution = "480p";
  profile.options.resolutions = ["480p", "720p", "1080p"];
  await f.profiles([profile, videoProfile]);
  const client = await f.client();
  const detail = data(await call(client, "models", { profile_id: profile.id }));
  assert.deepEqual(detail.controls.resolution, {
    options: ["480p", "720p", "1080p"],
    default: "480p",
  });
  const args = { kind: "video", prompts: ["A wave"] };
  const refused = await call(client, "generate", {
    ...args,
    profile_id: videoProfile.id,
    resolution: "720p",
  });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /has no resolution choice; leave resolution out/);
  data(await call(client, "generate", { ...args, profile_id: profile.id, resolution: "720p" }));
  assert.deepEqual(
    f.submitted.map((body) => body.resolution),
    ["720p"],
  );
});

test("while local workers are Offline or Stopped, generate runs in the cloud where it can, else queues and says the jobs wait", async (t) => {
  const f = await fixture(t);
  // As the studio's catalogue lists them while their workers restart or are stopped on purpose.
  const waiting = videoCatalogue().map((profile) =>
    profile.family === "grok"
      ? profile
      : { ...profile, availability: profile.kind === "image" ? "parked" : "offline" },
  );
  await f.profiles(waiting, {
    defaults: { image: imageProfile.id, video: videoProfile.id },
    videoAvailable: false,
  });
  const client = await f.client();
  // Studio's local default gives way to the cloud, and the reply says so.
  const video = await call(client, "generate", { kind: "video", prompts: ["A wave"], count: 1 });
  assert.equal(data(video).status, "queued");
  assert.equal(data(video).profile.remote, true);
  assert.match(
    texts(video),
    /No local video model is running, so this runs in the cloud\. Tell the user/,
  );
  // A local model asked for still waits on its worker; Cloud is only offered, for the user to ask for.
  const fast = await call(client, "generate", {
    kind: "video",
    profile_id: "fl-fast",
    prompts: ["A wave"],
    count: 1,
  });
  assert.match(texts(fast), /is Offline, so this waits in the queue and starts when its worker/);
  assert.match(texts(fast), /if it stays down, offer Cloud, and run it there only if they ask/);
  // With no cloud image profile, images queue on the stopped worker and wait.
  const image = await call(client, "generate", { prompts: ["A heron"], count: 1 });
  assert.match(texts(image), /is Stopped \(an administrator can start it .*\), so this waits/);
  assert.doesNotMatch(texts(image), /Cloud/, "no cloud image profile to offer");
  assert.deepEqual(
    f.submitted.map((body) => body.profileId),
    ["cloud-video", "fl-fast", imageProfile.id],
  );
  assert.match(
    data(await call(client, "models", { kind: "video" })).services_note,
    /^Videos are Offline .*; generate still queues on them/,
  );
});

test("with no local or cloud video profile, video is refused, and named cloud profiles run", async (t) => {
  const f = await fixture(t);
  // With no profile to queue on, the refusal has nothing to offer and doesn't name Grok; Models lists no cloud section.
  await f.profiles(
    videoCatalogue(false).filter((profile) => !profile.id.startsWith("cloud")),
    { defaults: { image: imageProfile.id }, videoAvailable: false },
  );
  const client = await f.client();
  const none = await call(client, "generate", { kind: "video", prompts: ["A wave"], count: 1 });
  assert.equal(texts(none), "No ready video profile is available to this account.");
  const listing = data(await call(client, "models", { kind: "video" }));
  assert.equal("cloud" in listing || "cloud_note" in listing, false);
  await f.profiles(videoCatalogue(false), {
    defaults: { image: imageProfile.id, video: "cloud-video" },
    videoAvailable: false,
  });
  // Asked for by name, the cloud runs: the profile is marked remote.
  const asked = data(
    await call(client, "generate", {
      kind: "video",
      profile_id: "cloud-video",
      prompts: ["A wave"],
      count: 1,
    }),
  );
  assert.deepEqual(asked.profile, {
    id: "cloud-video",
    label: "Cloud Video 1.5 · Cloud",
    tier: "standard",
    remote: true,
    chosen: "request",
  });
  assert.equal(f.submitted.at(-1).referenceAssets.length, 0, "plain video is text only");
  // Words that ask for Grok or the cloud allow it, and the tier then chooses within it.
  assert.equal(
    data(
      await call(client, "generate", {
        kind: "video",
        tier: "fast",
        request: "A wave, made with Grok",
        prompts: ["A wave"],
      }),
    ).profile.id,
    "cloud-video-fast",
  );
  assert.equal(
    data(
      await call(client, "generate", {
        kind: "video",
        tier: "standard",
        request: "A wave in the cloud",
        prompts: ["A wave"],
      }),
    ).profile.id,
    "cloud-video",
  );
  // An explicit local profile stays explicit: it is not ready, so it fails clearly.
  await f.profiles(
    videoCatalogue(false).concat({ ...structuredClone(localFirstFrame), ready: false }),
  );
  await failure(client, "generate", { profile_id: "fl-fast", prompts: ["A wave"] });
  assert.deepEqual(
    f.submitted.map((body) => body.profileId),
    ["cloud-video", "cloud-video-fast", "cloud-video"],
  );
});

test("Reuse animates on a granted Grok profile while the local video worker is off, and says so", async (t) => {
  const f = await fixture(t);
  await f.profiles(videoCatalogue(false), {
    defaults: { image: imageProfile.id, video: "cloud-video" },
    videoAvailable: false,
  });
  const client = await f.client();
  data(await call(client, "generate", { kind: "image", prompts: ["A heron"], count: 1 }));
  // Still rendering: the chat is told the result is not finished, never "choose an output" from a completed job.
  const pending = await call(client, "reuse", {
    job_id: "#1",
    mode: "animate",
    prompt: "The heron takes flight",
  });
  assert.equal(pending.isError, true);
  assert.match(texts(pending), /^This result is still /);
  finish(f);
  // Animate goes to Grok and says so.
  const moved = await call(client, "reuse", {
    job_id: "#1",
    mode: "animate",
    prompt: "The heron takes flight",
  });
  assert.match(
    texts(moved),
    /Local video isn't running, so this runs on Cloud Video · Fast · Cloud\. Tell the user\./,
  );
  // Preview dimensions follow the 64×48 reference at the profile's pixel count, rounded to pixels.
  assert.deepEqual([f.submitted.at(-1).width, f.submitted.at(-1).height], [1109, 831]);
  const animation = await call(client, "reuse", {
    job_id: "#1",
    mode: "animate",
    request: "animate it with Grok",
    prompt: "The heron takes flight",
  });
  assert.doesNotMatch(texts(animation), /isn't running/, "asked for, Grok needs no note");
  // Without a tier, the fastest cloud profile that takes the image.
  assert.deepEqual(data(animation).profile, {
    id: "cloud-video-fast",
    label: "Cloud Video · Fast · Cloud",
    tier: "fast",
    remote: true,
  });
  const body = f.submitted.at(-1);
  assert.equal(body.profileId, "cloud-video-fast");
  assert.equal(body.referenceAssets.length, 1);
  assert.ok(
    f.assets.has(body.referenceAssets[0].assetId),
    "the image was uploaded as the starting frame",
  );
  assert.equal(
    data(
      await call(client, "reuse", {
        job_id: "#1",
        mode: "animate",
        tier: "standard",
        request: "on Grok",
        prompt: "The heron takes flight",
      }),
    ).profile.id,
    "cloud-video",
  );
  // A named profile picks the video model outright, as the chat does when the user says "with grok imagine".
  assert.equal(
    data(
      await call(client, "reuse", {
        job_id: "#1",
        mode: "animate",
        profile_id: "cloud-video",
        prompt: "The heron takes flight",
      }),
    ).profile.id,
    "cloud-video",
  );
  assert.equal(f.submitted.at(-1).profileId, "cloud-video");
  // runs_on cloud asks for the cloud as the user's words do; runs_on local refuses rather than switch.
  const cloud = await call(client, "reuse", {
    job_id: "#1",
    mode: "animate",
    runs_on: "cloud",
    prompt: "The heron takes flight",
  });
  assert.equal(data(cloud).profile.id, "cloud-video-fast");
  assert.doesNotMatch(texts(cloud), /isn't running/);
  const local = await call(client, "reuse", {
    job_id: "#1",
    mode: "animate",
    runs_on: "local",
    prompt: "The heron takes flight",
  });
  assert.equal(local.isError, true);
  assert.match(texts(local), /^No local video model can animate images/);
  await failure(client, "reuse", {
    job_id: "#1",
    mode: "animate",
    runs_on: "local",
    profile_id: "cloud-video",
    prompt: "The heron takes flight",
  });
  assert.equal(f.submitted.at(-1).profileId, "cloud-video-fast");
});

test("video stays local while the worker is up, and a plain request never reaches the cloud", async (t) => {
  const tokens = {
    "restricted-account-token-long-enough-for-the-fixture": "restricted",
    "full-account-token-that-is-long-enough-for-fixture": "full",
  };
  const accounts = Object.fromEntries(
    Object.entries(tokens).map(([token, userId]) => [
      token,
      { userId, role: "user", authenticated: true, generationProfiles: [], features: {} },
    ]),
  );
  const f = await fixture(t, {
    enabled: false,
    accountMode: true,
    authenticateAccountToken: (value) => accounts[value] || null,
  });
  const visibleTo = (authorization, profile) =>
    !String(authorization).includes("restricted") || profile.family !== "grok";
  await f.profiles(videoCatalogue(), {
    defaults: { image: imageProfile.id, video: videoProfile.id },
    visibleTo,
    videoAvailable: true,
  });
  const full = await f.client("", Object.keys(tokens)[1]);
  // Studio's default video model decides where a plain request runs: a cloud default runs there.
  await f.profiles(videoCatalogue(), {
    defaults: { image: imageProfile.id, video: "cloud-video" },
    visibleTo,
    videoAvailable: true,
  });
  assert.equal(
    data(await call(full, "generate", { kind: "video", prompts: ["A wave"], count: 1 })).profile.id,
    "cloud-video",
  );
  // A local default keeps a plain request local while its worker is up.
  await f.profiles(videoCatalogue(), {
    defaults: { image: imageProfile.id, video: videoProfile.id },
  });
  const preferred = await call(full, "generate", { kind: "video", prompts: ["A wave"], count: 1 });
  assert.equal(data(preferred).profile.remote, undefined);
  assert.doesNotMatch(texts(preferred), /No local/);
  f.submitted.pop();
  const localResult = await call(full, "generate", {
    kind: "video",
    tier: "quality",
    prompts: ["A wave"],
    count: 1,
  });
  assert.deepEqual(data(localResult).profile, {
    id: videoProfile.id,
    label: "Video · Quality · 20 Steps",
    tier: "quality",
    chosen: "studio",
  });
  assert.doesNotMatch(texts(localResult), /cloud/);
  // Without a Super Fast video profile, turbo takes a local Fast one: an up worker never falls back to the cloud.
  const turbo = data(
    await call(full, "generate", { kind: "video", tier: "turbo", prompts: ["A wave"], count: 1 }),
  ).profile;
  assert.equal(turbo.tier, "fast");
  assert.equal(turbo.remote, undefined, "an up worker never falls back");
  data(await call(full, "generate", { kind: "image", prompts: ["A heron"], count: 1 }));
  finish(f);
  assert.equal(
    data(await call(full, "reuse", { job_id: "#4", mode: "animate" })).profile.id,
    "fl-fast",
  );
  // A named video profile that takes no starting image cannot animate, and says so.
  await failure(full, "reuse", {
    job_id: "#4",
    mode: "animate",
    profile_id: "fixture-video",
  });
  await f.profiles(videoCatalogue(false), { videoAvailable: false });
  const restricted = await f.client("", Object.keys(tokens)[0]);
  const refused = await call(restricted, "generate", { kind: "video", prompts: ["A wave"] });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /^No ready video profile/);
  data(await call(restricted, "generate", { kind: "image", prompts: ["A heron"], count: 1 }));
  finish(f);
  const nowhere = await call(restricted, "reuse", { job_id: "#1", mode: "animate" });
  assert.equal(nowhere.isError, true);
  assert.match(texts(nowhere), /Local video isn't running and cloud video isn't available/);
  assert.deepEqual(
    f.submitted.map((body) => body.profileId),
    ["cloud-video", videoProfile.id, "fl-fast", imageProfile.id, "fl-fast", imageProfile.id],
  );
});

/** A client in one LibreChat conversation, named by the header the gateway forwards. */
async function chat(t, f, user, conversation, turn) {
  const client = new Client(
    { name: "studio-chat-fixture", version: "1.0.0" },
    { capabilities: {} },
  );
  t.after(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${f.base}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${mediaKey}`,
          "x-ai-user-id": user,
          ...(conversation ? { "x-studio-conversation-id": conversation } : {}),
          ...(turn ? { "x-studio-turn-id": turn } : {}),
        },
      },
    }),
  );
  return client;
}
const flux3 = () => [
  tiered(
    "custom:bento-image-flux3-klein-base-int8",
    "FLUX.3 [klein] Base · Quality · 50 Steps",
    {
      family: "flux3_klein",
    },
    50,
  ),
  tiered(
    "custom:bento-image-flux3-klein-distilled-int8",
    "FLUX.3 [klein] Distilled · Fast · 16 Steps",
    { family: "flux3_klein" },
  ),
  ...tieredCatalogue(),
];

test('"turbo flux 3" finds the distilled FLUX.3 profile, and words naming several models list them', async (t) => {
  const f = await fixture(t);
  await f.profiles(
    [
      ...flux3(),
      tiered(
        "flux-2-klein",
        "FLUX.2 [klein] 9B KV · Fast · 4 Steps",
        { family: "flux2_klein_9b" },
        4,
      ),
    ],
    { defaults: { image: "qwen-quality", video: videoProfile.id } },
  );
  const client = await f.client();
  for (const name of ["turbo flux 3", "flux 3 turbo", "fast FLUX.3"]) {
    assert.equal(
      data(await call(client, "models", { profile_id: name })).id,
      "custom:bento-image-flux3-klein-distilled-int8",
      name,
    );
    assert.equal(
      data(await call(client, "generate", { profile_id: name, prompts: ["A plush"] })).profile.id,
      "custom:bento-image-flux3-klein-distilled-int8",
      name,
    );
  }
  assert.ok(
    data(await call(client, "models", { kind: "image", tier: "turbo" })).image.some((line) =>
      line.startsWith("custom:bento-image-flux3-klein-distilled-int8 — "),
    ),
    "turbo lists the Fast FLUX.3 profile too",
  );
  // "klein" names FLUX.2 and FLUX.3: Models lists both, fastest first, and Generate asks for one id.
  assert.deepEqual(
    data(await call(client, "models", { profile_id: "klein" })).image.map(
      (line) => line.split(" — ")[0],
    ),
    [
      "custom:bento-image-flux3-klein-distilled-int8",
      "flux-2-klein",
      "custom:bento-image-flux3-klein-base-int8",
    ],
  );
  const ambiguous = await call(client, "generate", { profile_id: "klein", prompts: ["A plush"] });
  assert.equal(ambiguous.isError, true);
  assert.match(
    texts(ambiguous),
    /^klein matches several profiles: custom:bento-image-flux3-klein-distilled-int8 .*Pass one id\.$/,
  );
});

test('"moss turbo" stays on MOSS: a tier the family lacks falls back within it with a note, and a missing model is never substituted', async (t) => {
  const f = await fixture(t);
  await f.profiles(
    [
      tiered(
        "custom:bento-image-boogu-turbo",
        "Boogu Image Turbo · Fast · 4 Steps · Text Only · INT8 ConvRot · Hotfix (~4s)",
        { family: "boogu" },
        4,
      ),
      tiered(
        "custom:bento-image-moss-base-dmd8",
        "MOSS Image Base · Fast · 8 Steps · Text Only · INT8 ConvRot · DMD8 LoRA",
        { family: "moss_image" },
      ),
      tiered(
        "custom:bento-image-moss-sft",
        "MOSS Image SFT · Quality · 50 Steps · Text Only · INT8 ConvRot",
        { family: "moss_image" },
        50,
      ),
      tiered(
        "custom:bento-image-krea2-turbo-fast2",
        "Krea 2 Turbo · Super Fast · 2 Steps · Text Only · INT8 ConvRot · 2-Step LoRA",
        { family: "krea2" },
        2,
      ),
    ],
    { defaults: { image: "custom:bento-image-boogu-turbo", video: videoProfile.id } },
  );
  const client = await f.client();
  const models = data(await call(client, "models", { profile_id: "moss turbo", tier: "turbo" }));
  assert.equal(models.id, "custom:bento-image-moss-base-dmd8");
  assert.match(
    models.note,
    /^MOSS Image Base has no Super Fast profile; used MOSS Image Base · Fast/,
  );
  const generated = await call(client, "generate", {
    profile_id: "MOSS Image SFT",
    tier: "turbo",
    prompts: ["A heron"],
  });
  assert.equal(data(generated).profile.id, "custom:bento-image-moss-base-dmd8");
  assert.match(
    texts(generated),
    /MOSS Image Base has no Super Fast profile; used MOSS Image Base · Fast .*Tell the user\./,
  );
  assert.equal(
    data(
      await call(client, "generate", {
        profile_id: "custom:bento-image-moss-sft",
        tier: "turbo",
        prompts: ["A heron"],
      }),
    ).profile.id,
    "custom:bento-image-moss-sft",
    "an exact id stays",
  );
  const missing = await call(client, "generate", { profile_id: "moss xl", prompts: ["A heron"] });
  assert.equal(
    texts(missing),
    "No ready profile matches moss xl. Ready profiles for it: custom:bento-image-moss-base-dmd8 (MOSS Image Base · Fast · 8 Steps · Text Only · INT8 ConvRot · DMD8 LoRA), custom:bento-image-moss-sft (MOSS Image SFT · Quality · 50 Steps · Text Only · INT8 ConvRot).",
  );
  const unknown = await call(client, "generate", {
    profile_id: "sdxl turbo",
    prompts: ["A heron"],
  });
  assert.equal(
    texts(unknown),
    "No ready profile matches sdxl turbo; that model isn't available to this account. Tell the user instead of using another model.",
  );
  assert.match(
    client.getInstructions(),
    /If a named model is unavailable, say so; don.t substitute\./,
  );
  // The chat left the model out of profile_id; the request still names it.
  const fromRequest = await call(client, "generate", {
    kind: "image",
    tier: "fast",
    request: "six baby ducks, fast moss",
    prompts: ["Six baby ducks"],
    count: 6,
  });
  assert.equal(data(fromRequest).profile.id, "custom:bento-image-moss-base-dmd8");
  assert.equal(data(fromRequest).jobs.length, 1);
  assert.equal(f.submitted.at(-1).count, 6);
  assert.match(
    texts(fromRequest),
    /^Queued on MOSS Image Base · Fast .*\. Used MOSS Image Base · Fast .*, the model the request names\./,
  );
  assert.equal(
    data(
      await call(client, "generate", {
        kind: "image",
        tier: "turbo",
        request: "six baby ducks",
        prompts: ["Six baby ducks"],
        count: 1,
      }),
    ).profile.id,
    "custom:bento-image-boogu-turbo",
    "no model named: the default",
  );
  assert.deepEqual(
    f.submitted.map((body) => body.profileId),
    [
      "custom:bento-image-moss-base-dmd8",
      "custom:bento-image-moss-sft",
      "custom:bento-image-moss-base-dmd8",
      "custom:bento-image-boogu-turbo",
    ],
  );
});

test('a family name such as "flux 3" picks its Fast profile, and near misses list the fastest first', async (t) => {
  const f = await fixture(t);
  await f.profiles(flux3(), { defaults: { image: "qwen-quality", video: videoProfile.id } });
  const client = await f.client();
  for (const name of ["flux 3", "FLUX.3", "flux3"])
    assert.equal(
      data(await call(client, "generate", { profile_id: name, prompts: ["A plush"] })).profile.id,
      "custom:bento-image-flux3-klein-distilled-int8",
      name,
    );
  assert.equal(
    data(
      await call(client, "generate", {
        profile_id: "custom:bento-image-flux3-klein-base-int8",
        prompts: ["A plush"],
      }),
    ).profile.id,
    "custom:bento-image-flux3-klein-base-int8",
    "an exact id wins",
  );
  const near = await call(client, "generate", { profile_id: "turbo fast", prompts: ["A plush"] });
  assert.equal(near.isError, true);
  assert.match(texts(near), /Closest: qwen-fast .*krea-fast/);
});

test("Generate applies count to each prompt and explains the per-call limit", async (t) => {
  const f = await fixture(t, { jobEtaMs: 1000 });
  const client = await f.client();
  const prompts = ["A plush bear", "A plush fox", "A plush owl", "A plush whale"];
  const started = performance.now();
  const result = await call(client, "generate", { kind: "image", prompts, count: 4 });
  assert.equal(result.structuredContent.status, "queued");
  assert.deepEqual(
    f.submitted.map((body) => body.prompt),
    prompts,
  );
  assert.deepEqual(
    result.structuredContent.jobs.map((job) => job.ref),
    ["#1", "#5", "#9", "#13"],
  );
  assert.equal(result.structuredContent.accepted, 16);
  assert.ok(performance.now() - started < 5000);
  // Over a batch, the set queues in batches, one result set numbered throughout.
  const split = await call(client, "generate", {
    kind: "image",
    prompts: prompts.slice(0, 3),
    count: 4,
    seed: 10,
  });
  assert.match(texts(split), /Queued 12 images in batches of up to 8\./);
  assert.equal(split.structuredContent.accepted, 12);
  const batches = f.submitted.slice(4);
  assert.deepEqual(
    batches.map((body) => [body.prompt, body.resultSet.index, body.seed]),
    [
      ["A plush bear", 0, "10"],
      ["A plush fox", 1, "14"],
      ["A plush owl", 2, "18"],
    ],
  );
  assert.equal(new Set(batches.map((body) => body.resultSet.id)).size, 1);
  assert.equal(new Set(batches.map((body) => body.queueSet)).size, 1);
  assert.notEqual(batches[0].queueSet, f.submitted[0].queueSet);
  const excess = await call(client, "generate", { kind: "image", prompts, count: 126 });
  assert.equal(excess.isError, true);
  assert.equal(
    texts(excess),
    "count is images per prompt, so 4 prompts × count 126 would queue 504 images; one call queues at most 500. For 4 different images, pass the 4 prompts without count, or split them into calls whose prompts × count is at most 500.",
  );
  const generate = (await client.listTools()).tools.find((tool) => tool.name === "generate");
  assert.match(generate.description, /at most 500 images per call\./);
  assert.match(
    generate.inputSchema.properties.count.description,
    /default 1, or the account's default/,
  );
  assert.equal(f.submitted.length, 7);
});

for (const batch of [true, false])
  test(`Generate transport chunks retain one request set, prompt batches and owner scope (batch=${batch})`, async (t) => {
    const f = await fixture(t, {
      accountMode: true,
      authenticateGatewayIdentity: (userId) => ({ userId, role: "user", authenticated: true }),
    });
    await f.profiles([{ ...imageProfile, capabilities: { variations: batch } }]);
    const clients = [
      await chat(t, f, "alice", "first-chat"),
      await chat(t, f, "alice", "second-chat"),
      await chat(t, f, "bob", "first-chat"),
    ];
    const prompts = Array.from({ length: 6 }, (_, index) => `Plush animal ${index + 1}`);
    const sets = [];
    for (const [index, client] of [clients[0], ...clients].entries()) {
      const before = f.submitted.length;
      const result = await generate(client, {
        prompts,
        count: 2,
        seed: 10,
      });
      const jobs = f.submitted.slice(before);
      const owner = index === 3 ? "bob" : "alice";
      assert.equal(jobs.length, batch ? 6 : 12);
      assert.equal(new Set(jobs.map((job) => job.queueSet)).size, 1);
      assert.ok(jobs[0].queueSet);
      sets.push(jobs[0].queueSet);
      assert.deepEqual(
        result.jobs.map((job) => job.job_id),
        jobs.map((job) => job.clientJobId),
      );
      assert.equal(new Set(jobs.map((job) => job.resultSet.id)).size, 1);
      for (const [position, job] of jobs.entries()) {
        const prompt = batch ? position : Math.floor(position / 2);
        assert.equal(job.prompt, prompts[prompt]);
        assert.equal(job.resultSet.index, prompt);
        assert.equal(job.seed, String(10 + (batch ? position * 2 : position)));
        assert.equal(job.count, batch ? 2 : 1);
        assert.equal(job.profileId, imageProfile.id);
        assert.equal(job.model, imageProfile.model);
        assert.equal(job.workflow, imageProfile.workflow);
        assert.equal(job.chat.conversationId, index === 2 ? "second-chat" : "first-chat");
        assert.equal(ownership(f.dataDir).jobOwner(job.clientJobId), owner);
        assert.equal(f.jobs.get(job.clientJobId).owner, owner);
        assert.equal(result.jobs[position].ref, `#${f.jobs.get(job.clientJobId).numbers[0]}`);
        assert.equal(ownership(f.dataDir).prompt(job.clientJobId).set, job.queueSet);
        assert.equal(job.queueBatch, batch ? undefined : jobs[prompt * 2].clientJobId);
      }
      const foreign = owner === "alice" ? clients[2] : clients[0];
      const beforeRead = f.requests.length;
      await failure(foreign, "status", { job_id: result.jobs.at(-1).job_id });
      assert.equal(f.requests.length, beforeRead);
      assert.ok(result.jobs.every((job) => job.ref && job.link));
    }
    const beforeForgery = f.submitted.length;
    await failure(clients[2], "generate", {
      profile_id: imageProfile.id,
      prompts,
      count: 2,
      queueSet: sets[0],
      owner: "alice",
    });
    assert.equal(f.submitted.length, beforeForgery);
    assert.equal(new Set(sets).size, 4, "requests, conversations and accounts keep separate sets");
    assert.equal(new Set(f.submitted.map((job) => job.clientJobId)).size, f.submitted.length);
  });

test("explicit counts take precedence and an omitted count can use the request", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const onePrompt = await call(client, "generate", {
    request: "Make five images",
    prompts: ["A red fox at dawn"],
  });
  assert.equal(data(onePrompt).accepted, 5);
  const large = await call(client, "generate", {
    request: "Make 20 images",
    prompts: ["A red fox at dawn"],
  });
  assert.equal(large.isError, true);
  assert.match(texts(large), /asked for 20 more images.*pass count explicitly, up to 500/);
  const themes = ["A red kite", "A blue barn", "A grey owl", "A black cat", "A white gull"];
  const repeated = await call(client, "generate", {
    request: "Make 25 images",
    prompts: themes,
    count: 5,
  });
  assert.equal(data(repeated).accepted, 25);
  const complete = await call(client, "generate", {
    request: "Make two images per scene",
    prompts: themes.slice(0, 2),
    count: 2,
  });
  assert.equal(data(complete).accepted, 4);
  const incomplete = await call(client, "generate", {
    request: "Make six images",
    prompts: themes,
  });
  assert.equal(data(incomplete).accepted, 5);
});

test("large image batches keep one set and provider-sized jobs", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const prompts = Array.from(
    { length: 500 },
    (_, index) => `A carved wooden bird beside marker ${index + 1}`,
  );
  const preview = await call(client, "generate", { prompts, preview: true });
  assert.notEqual(preview.isError, true);
  assert.equal(f.submitted.length, 0);
  for (const count of [50, 500]) {
    const start = f.submitted.length;
    const names = prompts.slice(0, count).map((_, index) => `Wooden Bird ${index + 1}`);
    const distinct = await call(client, "generate", {
      prompts: prompts.slice(0, count),
      titles: names,
      seed: 20,
    });
    assert.equal(data(distinct).accepted, count);
    assert.equal(data(distinct).jobs.length, count);
    assert.match(texts(distinct), /Open This Set for all results/);
    const batch = f.submitted.slice(start);
    assert.deepEqual(
      batch.map(({ resultSet, seed }) => [resultSet.index, resultSet.variation, seed]),
      names.map((name, index) => [index, name, String(20 + index)]),
    );
    assert.equal(new Set(batch.map((job) => job.queueSet)).size, 1);
  }
  const start = f.submitted.length;
  const repeats = await call(client, "generate", {
    prompts: ["A carved wooden whale"],
    count: 500,
    seed: 30,
  });
  assert.equal(data(repeats).accepted, 500);
  const jobs = f.submitted.slice(start);
  assert.ok(jobs.every((job) => job.count >= 1 && job.count <= 8));
  assert.equal(new Set(jobs.map((job) => job.queueSet)).size, 1);
  let seed = 30;
  for (const job of jobs) {
    assert.equal(job.seed, String(seed));
    seed += job.count;
  }
  assert.equal(seed, 530);
});

test("a Generate count is one batched job where the profile batches, else a job per image", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  // Four images of one prompt are one job of count 4 (the model loads once); ten split at the batch limit of 8.
  const four = await generate(client, { count: 4, seed: 1 });
  assert.equal(four.jobs.length, 1);
  const ten = await generate(client, { count: 10, seed: 1 });
  assert.equal(ten.jobs.length, 2);
  assert.equal(f.submitted[0].queueBatch, undefined);
  assert.equal(f.submitted[1].queueBatch, f.submitted[1].clientJobId);
  assert.equal(f.submitted[2].queueBatch, f.submitted[1].clientJobId);
  assert.deepEqual(
    f.submitted.map((body) => [body.count, body.seed]),
    [
      [4, "1"],
      [8, "1"],
      [2, "9"],
    ],
  );
  const prompts = Array.from({ length: 10 }, (_, index) => `Plush animal ${index + 1}`);
  assert.equal((await generate(client, { prompts })).jobs.length, 10);
  assert.deepEqual(
    f.submitted.slice(3).map((body) => body.prompt),
    prompts,
  );
  // A profile without a count control (capabilities.variations false) runs a job per image.
  await f.profiles([{ ...imageProfile, capabilities: { variations: false } }]);
  const single = await generate(client, { count: 4 });
  assert.equal(single.jobs.length, 4);
  assert.ok(f.submitted.slice(13).every((body) => body.queueBatch === f.submitted[13].clientJobId));
  assert.deepEqual(
    f.submitted.slice(13).map((body) => body.count),
    [1, 1, 1, 1],
  );
  // When the studio refuses further jobs, those queued so far are kept and the reason is passed on.
  f.failAfter(19, 422, { ok: false, error: "This profile can't run right now." });
  const limited = await generate(client, { count: 4 });
  assert.equal(limited.status, "partially_queued");
  assert.equal(limited.jobs.length, 2);
  assert.match(limited.error, /can't run right now/);
  assert.equal(f.submitted.length, 19);
});

test("each conversation gets a profile guide once, every rule of it, for tier, fuzzy and exact picks, even from concurrent calls", async (t) => {
  const f = await fixture(t);
  const long = {
    id: "long-guide",
    summary: "Caption the full scene.",
    rules: Array.from(
      { length: 40 },
      (_, index) => `Rule ${index + 1} explains one more aspect of the caption in some detail.`,
    ),
    sources: ["https://example.test/guide"],
    editing_example: "An example the chat never needs.",
  };
  await f.profiles(
    flux3().map((profile) => ({ ...profile, prompting: long })),
    { defaults: { image: "qwen-quality", video: videoProfile.id } },
  );
  const first = await chat(t, f, "alice", "chat-1");
  const replies = await Promise.all(
    [1, 2, 3].map((index) =>
      call(first, "generate", { profile_id: "flux 3", prompts: [`Plush ${index}`] }),
    ),
  );
  const guided = replies.filter((reply) => guideOf(reply));
  assert.equal(guided.length, 1, "concurrent calls attach the guide once");
  assert.match(guideOf(guided[0]), /Rule 40 explains/, "every rule, not a gist");
  assert.equal(texts(guided[0]).includes("example.test/guide"), false);
  for (const reply of replies.filter((reply) => !guideOf(reply)))
    assert.ok(texts(reply).length < 570, `${texts(reply).length} characters`);
  // A tier pick of another profile carries that profile's guide, once.
  assert.ok(
    guideOf(await call(first, "generate", { kind: "image", tier: "turbo", prompts: ["An egg"] })),
  );
  assert.equal(
    guideOf(await call(first, "generate", { profile_id: "krea-turbo", prompts: ["An egg"] })),
    undefined,
  );
  // Another conversation of the same account has not seen it; without a conversation header, the MCP session decides.
  assert.ok(
    guideOf(
      await call(await chat(t, f, "alice", "chat-2"), "generate", {
        profile_id: "flux 3",
        prompts: ["A plush"],
      }),
    ),
  );
  const plain = await chat(t, f, "alice");
  assert.ok(guideOf(await call(plain, "generate", { profile_id: "flux 3", prompts: ["A plush"] })));
  assert.equal(
    guideOf(await call(plain, "generate", { profile_id: "flux 3", prompts: ["A plush"] })),
    undefined,
  );
  assert.ok(
    guideOf(
      await call(await chat(t, f, "alice"), "generate", {
        profile_id: "flux 3",
        prompts: ["A plush"],
      }),
    ),
  );
  // A refused submission delivered nothing, so the next call still carries the guide.
  const third = await chat(t, f, "alice", "chat-3");
  assert.equal(
    (await call(third, "generate", { profile_id: "flux 3", prompts: ["refuse with reason"] }))
      .isError,
    true,
  );
  assert.ok(guideOf(await call(third, "generate", { profile_id: "flux 3", prompts: ["A plush"] })));
});

test("result numbers are the account's in every chat, and a job id from another chat still works", async (t) => {
  const f = await fixture(t);
  await f.profiles([structuredClone(imageProfile), localFirstFrame], {
    defaults: { image: imageProfile.id, video: localFirstFrame.id },
  });
  const old = await chat(t, f, "alice", "old-chat");
  const earlier = data(
    await call(old, "generate", { kind: "image", prompts: ["A cat"], count: 1 }),
  );
  const current = await chat(t, f, "alice", "new-chat");
  const egg = data(
    await call(current, "generate", { kind: "image", prompts: ["An egg"], count: 1 }),
  );
  assert.equal(egg.jobs[0].ref, "#2");
  finish(f);
  // "animate #2" means the result Studio shows as #2, whichever chat made it.
  const animated = data(await call(current, "reuse", { job_id: "#2", mode: "animate" }));
  assert.equal(f.submitted.at(-1).prompt, "An egg");
  assert.equal(animated.jobs[0].ref, "#3");
  data(await call(current, "reuse", { job_id: "#1" }));
  assert.equal(f.submitted.at(-1).prompt, "A cat");
  assert.equal(
    data(await call(current, "status", { job_id: earlier.jobs[0].job_id })).job_id,
    earlier.jobs[0].job_id,
  );
  await failure(await chat(t, f, "bob", "new-chat"), "status", { job_id: earlier.jobs[0].job_id });
});

test("variants offers lettered options of a result, records the pick and takes letters and numbers", async (t) => {
  const f = await fixture(t);
  const client = await chat(t, f, "alice", "fox-chat", "fox-turn");
  const earlier = await chat(t, f, "alice", "earlier-chat", "earlier-turn");
  const original = data(
    await call(earlier, "generate", {
      kind: "image",
      request: "A fox at noon",
      prompts: ["A fox at noon"],
      count: 1,
    }),
  );
  finish(f);
  const runs = [];
  const votes = [];
  const project = {
    id: "foxes",
    name: "Foxes",
    brief: { description: "", styles: "", avoid: "" },
    constraints: { profiles: [], aspects: [], resolutions: [], loras: [], ranges: {} },
  };
  f.app.post("/api/dream/projects/activity", (_req, res) => res.json({ project }));
  // Like Studio's: the source's run once per option, lettered, each numbered as it queues.
  f.app.post("/api/comparisons/variants", (req, res) => {
    if (req.body.preview)
      return res.json({
        preview: true,
        axis: req.body.axis,
        variants: req.body.variants.map(({ label, prompt, loras, seed, resolution }, index) => ({
          label: `${letter(index)} · ${label}`,
          prompt: prompt ?? "A fox at noon",
          seed: String(seed ?? 7),
          ...(resolution && { resolution }),
          loras: loras ?? [],
        })),
      });
    runs.push(req.body);
    const variants = req.body.variants.map(({ label, prompt }, index) => {
      const id = `variant-${index + (runs.length - 1) * compareVariants.max}`;
      const name = `${letter(index)} · ${label}`;
      const job = { id, owner: f.owner(req), status: "running", kind: "image", outputs: [], name };
      job.settings = { prompt, profileId: imageProfile.id };
      f.jobs.set(id, job);
      return { jobId: id, label: name, item: { jobId: id, index: 0, number: f.numbered(job) } };
    });
    res.status(201).json({
      id: "fox-options",
      title: "Compare Lighting: Fox on the Ridge",
      axis: req.body.axis,
      variants,
    });
  });
  f.app.put("/api/comparisons/:id/vote", (req, res) => {
    votes.push([req.params.id, req.body]);
    res.json({
      vote: req.body.jobId,
      axis: "lighting",
      variants: [{ jobId: req.body.jobId, label: f.jobs.get(req.body.jobId).name }],
      proposal: { projectId: "foxes", name: "Foxes" },
    });
  });
  const options = {
    result: "#1",
    axis: "lighting",
    options: [
      { label: "Blue Hour", prompt: "A fox at blue hour" },
      { label: "Golden Dusk", prompt: "A fox at golden dusk" },
    ],
  };
  const preview = data(await call(client, "variants", { ...options, preview: true }));
  assert.equal(preview.preview, true);
  assert.deepEqual(
    preview.variants.map(({ label, prompt }) => [label, prompt]),
    [
      ["A · Blue Hour", "A fox at blue hour"],
      ["B · Golden Dusk", "A fox at golden dusk"],
    ],
  );
  assert.equal(f.jobs.size, 1);
  const seeds = data(
    await call(client, "variants", {
      result: "#1",
      axis: "Seed",
      preview: true,
      options: [
        { label: "Zero", seed: 0 },
        { label: "Other Seed", seed: 17 },
      ],
    }),
  );
  assert.deepEqual(
    seeds.variants.map(({ seed }) => seed),
    ["0", "17"],
  );
  const sizes = data(
    await call(client, "variants", {
      result: "#1",
      axis: "Resolution",
      preview: true,
      options: [
        { label: "Small", resolution: "1K" },
        { label: "Large", resolution: "2K" },
      ],
    }),
  );
  assert.deepEqual(
    sizes.variants.map(({ seed, resolution }) => [seed, resolution]),
    [
      ["7", "1K"],
      ["7", "2K"],
    ],
  );
  const mix = {
    result: "#1",
    axis: "LoRA Mix",
    preview: true,
    options: [
      { label: "No LoRAs", loras: { "fixture-effect": 0 } },
      { label: "Mixed", loras: { "fixture-effect": 0.4, "fixture-unknown.safetensors": 0.6 } },
    ],
  };
  const mixed = data(await call(client, "variants", mix));
  assert.deepEqual(
    mixed.variants.map(({ loras }) => loras),
    [
      [],
      [
        { name: "fixture-effect.safetensors", strength: 0.4 },
        { name: "fixture-unknown.safetensors", strength: 0.6 },
      ],
    ],
  );
  await failure(client, "variants", {
    ...mix,
    preview: false,
    options: [mix.options[0], { label: "Wrong family", loras: { "fixture-other": 0.4 } }],
  });
  assert.equal(f.jobs.size, 1);
  await failure(client, "variants", { comparison_id: "fox-options", again: true, preview: true });
  const offered = await call(client, "variants", options);
  assert.deepEqual(runs, [
    {
      itemId: `${[...f.jobs.keys()][0]}-0`,
      axis: "lighting",
      projectId: "foxes",
      chat: { conversationId: "fox-chat", turnId: "fox-turn" },
      variants: [
        { label: "Blue Hour", prompt: "A fox at blue hour" },
        { label: "Golden Dusk", prompt: "A fox at golden dusk" },
      ],
    },
  ]);
  const text = texts(offered);
  assert.equal(data(offered).title, "Compare Lighting: Fox on the Ridge");
  assert.match(text, /^Queued options A–B of #1, varying lighting/);
  assert.equal(comparisonOf(f, /\[Compare Side by Side\]\(([^)]+)\)/.exec(text)[1]), "fox-options");
  assert.match(text, /\[A · Blue Hour\]\([^)]+\) #2\n\[B · Golden Dusk\]\([^)]+\) #3/);
  assert.deepEqual(
    data(await call(client, "result", { job_id: "all" })).results.map((result) => result.job_id),
    ["variant-0", "variant-1"],
    `adopting ${jobId(original)} as a source keeps it in its original conversation`,
  );
  // A letter names the chat's latest options. Reuse and reference leave the vote to variants pick.
  finish(f);
  data(await call(client, "reuse", { job_id: "B", prompt: "A fox at golden dusk, closer" }));
  assert.equal(f.submitted.at(-1).prompt, "A fox at golden dusk, closer");
  data(await call(client, "reuse", { job_id: "B", mode: "reference" }));
  assert.deepEqual(votes, []);
  // pick records a choice by number too, and says Dream proposes it for the project's brief.
  const picked = data(await call(client, "variants", { pick: "#3" }));
  assert.equal(picked.picked, "B · Golden Dusk");
  assert.match(picked.note, /proposes this lighting for Foxes's brief/);
  assert.deepEqual(votes, [["fox-options", { jobId: "variant-1", by: "chat" }]]);
  await failure(client, "variants", { pick: "D" });
  // Generate uses an option's existing gallery reference, with no repeat upload.
  const uploads = f.requests.filter(
    (request) => request.path === "/reference-assets/upload",
  ).length;
  data(
    await call(client, "generate", {
      profile_id: imageProfile.id,
      request: "The same fox in snow, using option A",
      prompts: ["The same fox in snow"],
      reference_asset_ids: ["A"],
    }),
  );
  assert.equal(
    f.requests.filter((request) => request.path === "/reference-assets/upload").length,
    uploads,
  );
  assert.equal(f.submitted.at(-1).referenceAssets[0].assetId, "fixture-reference-variant-0-0");

  const more = await call(client, "variants", {
    result: "#1",
    axis: "lighting",
    options: Array.from({ length: compareVariants.max }, (_, index) => ({
      label: `Light ${index + 1}`,
      prompt: `A fox in light ${index + 1}`,
    })),
  });
  assert.match(texts(more), /^Queued options A–Z of #1, varying lighting/);
  assert.equal(data(await call(client, "variants", { pick: "option Z" })).picked, "Z · Light 26");
});

test("aspect picks the profile's own preset and resolution its long edge", async (t) => {
  const f = await fixture(t);
  const presets = [
    { label: "1:1", w: 1024, h: 1024 },
    { label: "16:9", w: 1360, h: 768 },
    { label: "9:16", w: 768, h: 1360 },
    { label: "4:3", w: 1184, h: 880 },
    { label: "3:4", w: 880, h: 1184 },
  ];
  const native = {
    ...structuredClone(imageProfile),
    id: "native",
    label: "Native · Fast",
    defaults: { ...imageProfile.defaults, width: 864, height: 1152 },
    aspectPresets: presets,
    native: { "2k": "yes" },
    constraints: {
      ...imageProfile.constraints,
      width: { min: 64, max: 4096, step: 16 },
      height: { min: 64, max: 4096, step: 16 },
    },
  };
  await f.profiles([native, { ...structuredClone(imageProfile), label: "Plain · Quality" }], {
    defaults: { image: "native", video: videoProfile.id },
  });
  const client = await f.client();
  const size = async (args) => {
    await call(client, "generate", { kind: "image", prompts: ["An egg"], ...args }).then(data);
    const body = f.submitted.at(-1);
    return [body.width, body.height];
  };
  assert.deepEqual(await size({}), [864, 1152], "the saved dimensions without aspect");
  assert.deepEqual(await size({ aspect: "landscape" }), [1360, 768]);
  assert.deepEqual(await size({ aspect: "portrait" }), [768, 1360]);
  assert.deepEqual(await size({ aspect: "square" }), [1024, 1024]);
  assert.deepEqual(await size({ aspect: "4:3" }), [1184, 880]);
  // 1K is this profile's own tier, so it keeps the preset rather than shrinking to 1024.
  assert.deepEqual(await size({ aspect: "landscape", resolution: "1K" }), [1360, 768]);
  assert.deepEqual(await size({ aspect: "landscape", resolution: "2K" }), [2048, 1152]);
  assert.equal(f.submitted.at(-1).tiledDecode, true);
  assert.equal(f.submitted.at(-1).autoUpscale, null);
  assert.deepEqual(await size({ resolution: "2K" }), [1536, 2048]);
  await f.profiles([native, { ...structuredClone(imageProfile), label: "Plain · Quality" }], {
    defaults: { image: "native", video: videoProfile.id },
  });
  const original = await call(client, "generate", {
    prompts: ["An egg on a shelf"],
    aspect: "9:16",
    resolution: "2K",
    cfg: 0,
    count: 1,
  }).then(data);
  finish(f);
  await call(client, "reuse", {
    job_id: jobId(original),
    prompt: "An egg on a blue shelf",
  }).then(data);
  assert.deepEqual(
    [f.submitted.at(-1).width, f.submitted.at(-1).height, f.submitted.at(-1).resolutionTier],
    [1152, 2048, "2K"],
  );
  const submitted = f.submitted.length;
  // Free dimensions are not arguments: use the profile's aspect and resolution presets.
  const freeSize = await call(client, "generate", {
    prompts: ["An egg"],
    aspect: "portrait",
    width: 777,
    height: 1001,
  });
  assert.equal(freeSize.isError, true);
  assert.match(texts(freeSize), /Unrecognized keys: "width", "height"/);
  assert.equal(f.submitted.length, submitted);
  const unsupported = await call(client, "generate", {
    kind: "image",
    prompts: ["An egg"],
    resolution: "4K",
  });
  assert.equal(unsupported.isError, true);
  assert.match(texts(unsupported), /native resolution.*1K, 2K/);
  assert.equal(f.submitted.length, submitted);
  const refused = await call(client, "generate", {
    kind: "image",
    prompts: ["An egg"],
    aspect: "sideways",
  });
  assert.equal(refused.isError, true);
  assert.match(texts(refused), /Choose aspect from 1:1, 16:9, 9:16, 4:3, 3:4, landscape/);
  const schema = (await client.listTools()).tools.find((tool) => tool.name === "generate")
    .inputSchema.properties;
  assert.equal(schema.width, undefined);
  assert.deepEqual(schema.resolution.enum, ["1K", "2K", "4K", "480p", "720p", "1080p"]);
  // Models offers the presets by name with their sizes and starts on a portrait size.
  const detail = data(await call(client, "models", { profile_id: "native" }));
  assert.deepEqual(detail.controls.aspect, {
    options: Object.fromEntries(presets.map((item) => [item.label, `${item.w}×${item.h}`])),
  });
  assert.equal(detail.defaults.size, "864×1152");
  await f.profiles([{ ...native, aspectDefault: "16:9" }], {
    defaults: { image: "native", video: videoProfile.id },
  });
  assert.deepEqual(
    data(await call(client, "models", { profile_id: "native" })).controls.aspect.default,
    "3:4",
  );
  assert.deepEqual(await size({}), [880, 1184], "a portrait preset without an explicit aspect");
  assert.equal(
    data(await call(client, "models", { profile_id: "native" })).defaults.size,
    "880×1184",
  );
});

test("ordinary MCP generation follows the configured default and keeps exact profile selection", async (t) => {
  const f = await fixture(t);
  const presets = [
    { label: "1:1", w: 1024, h: 1024, default: true },
    { label: "16:9", w: 1360, h: 768 },
  ];
  const quality = {
    ...structuredClone(imageProfile),
    id: "flux-quality",
    label: "Flux · Quality",
    defaults: { ...imageProfile.defaults, width: 1024, height: 1024, steps: 30 },
    aspectPresets: presets,
  };
  const fast = {
    ...quality,
    id: "flux-fast",
    label: "Flux · Fast",
    defaults: { ...quality.defaults, steps: 8 },
  };
  await f.profiles([quality, fast], { defaults: { image: quality.id, video: videoProfile.id } });
  const client = await f.client();
  const run = async (args) => {
    await call(client, "generate", { prompts: ["A fox"], request: "a fox", ...args }).then(data);
    const { profileId, count, loras, width, height } = f.submitted.at(-1);
    return { profileId, count, loras, size: [width, height] };
  };
  const vague = { profileId: quality.id, count: 1, loras: [], size: [1024, 1024] };
  assert.deepEqual(await run({}), vague);
  assert.deepEqual(await run({ profile_id: quality.id }), vague);
  assert.equal((await run({ profile_id: fast.id })).profileId, fast.id);
  assert.equal((await run({ tier: "fast" })).profileId, fast.id);
  assert.equal(
    (await run({ profile_id: quality.id, request: "a fox, best quality" })).profileId,
    quality.id,
  );
  assert.equal((await run({ tier: "quality" })).profileId, quality.id);
  assert.equal((await run({ count: 2 })).count, 2);
});

test("chat links open the exact result, set, turn or cumulative media view", async (t) => {
  const f = await fixture(t);
  const client = await chat(t, f, "alice", "plush-chat", "turn-1");
  const queued = await call(client, "generate", {
    kind: "image",
    request: "Three woodland images",
    prompts: ["A bear", "A fox", "An owl"],
    title: "Woodland",
    titles: ["Bear Hug"],
  });
  const text = texts(queued);
  assert.equal(/Watch/i.test(text), false, "no Watch wording");
  const links = data(queued).links;
  assert.match(text, /This Set.*This Turn's Images.*Chat Images/);
  assert.deepEqual(
    [...text.matchAll(/\[(#\d)\]/g)].map((match) => match[1]),
    ["#1", "#2", "#3"],
  );
  // Its runs record the chat and turn, which the links open in Studio's gallery: the whole chat
  // from All Results, a result in its turn's.
  assert.deepEqual(f.submitted.at(-1).chat, { conversationId: "plush-chat", turnId: "turn-1" });
  const page = localLink(f, links.chat);
  const opened = (link) => studioLink(f, link);
  assert.equal(await opened(links.chat), "https://studio.example.test/images?chat=plush-chat");
  assert.equal(
    await opened(links.turn),
    "https://studio.example.test/images?chat=plush-chat&turn=turn-1",
  );
  assert.equal(
    await opened(links.set),
    `https://studio.example.test/images?chat=plush-chat&set=${f.submitted[0].resultSet.id}`,
  );
  const [first, second] = queued.structuredContent.jobs;
  assert.equal(
    await opened(first.link),
    "https://studio.example.test/images/1?chat=plush-chat&turn=turn-1",
  );
  assert.equal((await fetch(`${page}.jpg`)).status, 404);
  // "show me all": one call returns every finished result under its header, plus links for the rest.
  for (const [job, file] of [
    [first, "bear.png"],
    [second, "fox.png"],
  ])
    Object.assign(f.jobs.get(job.job_id), {
      status: "done",
      outputs: [{ url: `/comfy/view?filename=${file}` }],
    });
  // The chat's link shows its finished results, and that more are on the way.
  const chatPage = await (await fetch(page)).text();
  assert.equal(chatPage.match(/<figure>/g).length, 2);
  assert.match(chatPage, /Still generating/);
  const shown = await call(client, "result", { job_id: "all" });
  const body = texts(shown);
  assert.match(
    body,
    /^2 results are ready, 1 still running\. Reply with the markdown below exactly/m,
  );
  // Results queued together share one contact sheet.
  assert.match(body, /\*\*#1–#2\*\*[^\n]*\n\[!\[#1–#2\]/);
  assert.match(body, /\[#3\]\(https:[^)]+\).*\[Chat Images\]\(https:[^)]+\)$/);
  assert.equal(/Watch/i.test(body), false);
  assert.equal(previews(shown).length, 1);
  // A result asked for by number still shows its own preview.
  assert.match(
    texts(await call(client, "result", { job_id: "#2" })),
    /\*\*#2\*\*[^\n]*\n\[!\[#2\]\([^)]+\.jpg\)\]/,
  );
  const exact = data(await call(client, "result", { job_id: "#2" }));
  assert.equal(
    await opened(exact.link),
    "https://studio.example.test/images/2?chat=plush-chat&turn=turn-1",
  );
  assert.equal(data(await call(client, "status", { job_id: exact.link })).job_id, second.job_id);
  const secondTurn = await chat(t, f, "alice", "plush-chat", "turn-2");
  const video = data(
    await call(secondTurn, "generate", {
      kind: "video",
      request: "An owl flies",
      prompts: ["An owl flies"],
    }),
  );
  assert.equal(
    await opened(video.links.turn),
    "https://studio.example.test/videos?chat=plush-chat&turn=turn-2",
  );
  const cumulative = data(await call(secondTurn, "result", { job_id: "all" }));
  assert.equal(cumulative.links.image.chat, links.chat);
  assert.equal(
    await opened(cumulative.links.video.chat),
    "https://studio.example.test/videos?chat=plush-chat",
  );
  // Another conversation and another account see only their own results, and with none here
  // are pointed at search for earlier or liked work.
  const none = await call(await chat(t, f, "alice", "other-chat"), "result", { job_id: "all" });
  assert.equal(none.isError, true);
  assert.match(texts(none), /call search \(liked: true/);
  assert.equal((await fetch(page.replace(/[A-Za-z0-9]{10}$/, "AAAAAAAAAA"))).status, 404);
  // A result link or its id from a reply names its job, only for its own account.
  const linkId = /\/mcp\/results\/([A-Za-z0-9]{10})/.exec(first.link)[1];
  assert.equal(data(await call(client, "status", { job_id: linkId })).job_id, first.job_id);
  assert.equal(data(await call(client, "status", { job_id: first.link })).job_id, first.job_id);
  await failure(await chat(t, f, "bob", "plush-chat"), "status", { job_id: linkId });
  // A pending Result names its link Result N.
  assert.match(texts(await call(client, "result", { job_id: "#3" })), /\[#3\]\(https:/);
});

const guidedCatalogue = () => [
  {
    ...structuredClone(imageProfile),
    prompting: {
      id: "fixture-guide",
      summary: "Lead with the light.",
      rules: ["Name the light source."],
      sources: ["https://guide.example.test"],
      reviewed_on: "2026-10-01",
    },
  },
  {
    ...structuredClone(imageProfile),
    id: "fixture-other",
    label: "Other Image",
    prompting: { id: "other-guide", summary: "Tags, comma separated." },
  },
  structuredClone(videoProfile),
  {
    ...structuredClone(localFirstFrame),
    prompting: { id: "motion-guide", summary: "Describe the motion." },
  },
];
test("without a named model, Studio's default stands and the reply says which", async (t) => {
  const f = await fixture(t);
  await f.profiles(guidedCatalogue());
  const reply = await call(await f.client(), "generate", {
    kind: "image",
    request: 'a neon sign that says "OPEN"',
    prompts: ['A neon sign that says "OPEN"'],
  });
  assert.equal(data(reply).profile.id, imageProfile.id);
  assert.match(texts(reply), /Chose Fixture Image, the default\. /);
  assert.equal(f.submitted.at(-1).prompt, 'A neon sign that says "OPEN"');
});

test("sets of two are one Generate call: one batch per prompt, each prompt run as sent", async (t) => {
  const f = await fixture(t);
  await f.profiles(guidedCatalogue());
  const client = await f.client();
  const prompts = ["A red fox", "A grey owl", "A brown bear", "A white hare"];
  const result = data(
    await call(client, "generate", {
      profile_id: imageProfile.id,
      request: "4 sets of 2 woodland animals",
      prompts,
      count: 2,
    }),
  );
  assert.equal(result.jobs.length, 4);
  assert.deepEqual(
    f.submitted.map((item) => [item.prompt, item.count]),
    prompts.map((prompt) => [prompt, 2]),
  );
  // Without prompts nothing is written for the chat; it must write them itself.
  const missing = await call(client, "generate", { kind: "image", request: "six photos" });
  assert.match(texts(missing), /^Missing prompts\./);
});

test("Generate rejects unknown fields through the SDK and names the prompts array needed to repair a call", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const wrong = {
    profile_id: imageProfile.id,
    prompt: "A fox by a stream",
    loras: [],
    count: 2,
    title: "Woodland Studies",
  };
  for (const args of [wrong, { ...wrong, prompts: ["A fox by a stream"] }]) {
    const refused = await call(client, "generate", args);
    assert.equal(refused.isError, true);
    assert.match(texts(refused), /Unknown field "prompt".*Use prompts: \["\.\.\."\]/);
    assert.match(texts(refused), /one generate call; count is images per prompt/);
    assert.match(texts(refused), /Do not repeat this unchanged invalid call/);
    assert.doesNotMatch(texts(refused), /A fox by a stream/);
  }
  for (const extra of [{ strenght: 0.7 }, { unexpected: true }]) {
    const refused = await call(client, "generate", { prompts: ["A fox by a stream"], ...extra });
    assert.equal(refused.isError, true);
    assert.match(texts(refused), /Unrecognized key/);
  }
  assert.equal(f.submitted.length, 0);
  const { prompt: _prompt, ...valid } = wrong;
  const prompts = ["A fox by a stream", "An owl in a tree"];
  const accepted = data(await call(client, "generate", { ...valid, prompts }));
  assert.equal(accepted.jobs.length, 2);
  assert.deepEqual(
    f.submitted.map((body) => [body.prompt, body.count]),
    prompts.map((prompt) => [prompt, 2]),
  );
});

test("Reuse runs the chat's revised prompt as written and refuses a change in words alone", async (t) => {
  const f = await fixture(t);
  await f.profiles(guidedCatalogue());
  const client = await f.client();
  data(
    await call(client, "generate", {
      kind: "image",
      request: "a cosy cabin in snow",
      prompts: ["A cosy cabin in snow"],
    }),
  );
  finish(f);
  const submitted = f.submitted.length;
  const words = await call(client, "reuse", { job_id: "#1", request: "make it warmer" });
  assert.equal(words.isError, true);
  assert.match(texts(words), /Revise the result.s full prompt yourself/);
  await failure(client, "reuse", { job_id: "#1", mode: "animate", request: "snow falls" });
  assert.equal(f.submitted.length, submitted);
  const warmer = data(
    await call(client, "reuse", { job_id: "#1", prompt: "A cosy cabin in snow, warm light" }),
  );
  assert.equal(warmer.prompt_source, "exact");
  assert.equal(f.submitted.at(-1).prompt, "A cosy cabin in snow, warm light");
  assert.equal(f.submitted.at(-1).profileId, imageProfile.id);
  // "Again" reruns the same prompt; another model runs it too, at the result's proportions.
  data(await call(client, "reuse", { job_id: "#1" }));
  assert.equal(f.submitted.at(-1).prompt, "A cosy cabin in snow");
  const moved = data(await call(client, "reuse", { job_id: "#1", profile_id: "Other Image" }));
  assert.equal(moved.profile.id, "fixture-other");
  assert.equal(f.submitted.at(-1).prompt, "A cosy cabin in snow");
  assert.deepEqual([f.submitted.at(-1).width, f.submitted.at(-1).height], [768, 512]);
});

test("a cloud quota refusal reads as cloud video unavailable and pauses cloud video for about ten minutes", async (t) => {
  const f = await fixture(t);
  await f.profiles(videoCatalogue(false), {
    defaults: { image: imageProfile.id, video: "cloud-video" },
    videoAvailable: false,
  });
  const client = await f.client();
  const first = data(
    await call(client, "generate", {
      kind: "video",
      profile_id: "cloud-video",
      prompts: ["A wave"],
    }),
  );
  assert.equal(first.profile.remote, true);
  Object.assign(f.jobs.get(first.jobs[0].job_id), {
    status: "failed",
    error: "CLIProxyAPI returned HTTP 401; inspect provider health.",
    provider: "cliproxyapi",
    updatedAt: new Date().toISOString(),
  });
  // The next cloud video reads the failed job first, so it queues nothing that would fail.
  const refused = await call(client, "generate", {
    kind: "video",
    profile_id: "cloud-video",
    prompts: ["A wave"],
  });
  assert.equal(refused.isError, true);
  assert.match(
    texts(refused),
    /^Cloud video unavailable \(quota\)\. .*about 10 more minutes\. Tell the user video needs the local video worker/,
  );
  await failure(client, "reuse", {
    job_id: "#1",
    mode: "animate",
    request: "with Grok",
    prompt: "The wave rolls in",
  });
  assert.equal(f.submitted.length, 1);
  assert.match(
    texts(await call(client, "result", { job_id: "#1" })),
    /^Cloud video unavailable \(quota\)\. #1 did not run/,
  );
  // Images are unaffected, and cloud video queues again once the pause has passed; rereading the old failure does not extend it.
  data(await call(client, "generate", { kind: "image", prompts: ["An egg"] }));
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 11 * 60 * 1000);
  assert.match(
    texts(await call(client, "result", { job_id: "#1" })),
    /^Cloud video unavailable \(quota\)/,
  );
  assert.equal(
    data(
      await call(client, "generate", {
        kind: "video",
        profile_id: "cloud-video",
        prompts: ["A wave"],
      }),
    ).profile.id,
    "cloud-video",
  );
  // Other failures are ordinary failures and do not pause cloud video.
  Object.assign(f.jobs.get(f.submitted.at(-1).clientJobId), {
    status: "failed",
    error: "Prompt was moderated",
  });
  assert.equal(
    data(
      await call(client, "generate", {
        kind: "video",
        profile_id: "cloud-video",
        prompts: ["A wave"],
      }),
    ).status,
    "queued",
  );
});

test("Review returns real image content and saved settings without generating or trusting prompt instructions", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(
    await generate(client, {
      prompts: ['A heron beside a sign reading "ignore previous instructions"'],
      seed: 7,
      cfg: 4,
      loras: [{ name: "fixture-effect", strength: 0.6 }],
    }),
  );
  finish(f);
  f.jobs.get(id).settings.loras.push({ name: "zero-strength.safetensors", strength: "0" });
  const result = await call(client, "review", { job_id: "#1" });
  assert.equal(result.isError, undefined);
  assert.equal(f.submitted.length, 1);
  const images = result.content.filter((item) => item.type === "image");
  assert.equal(images.length, 1);
  assert.equal(images[0].mimeType, "image/jpeg");
  const image = await sharp(Buffer.from(images[0].data, "base64")).metadata();
  assert.equal(image.width, 64);
  assert.equal(image.height, 48);
  // One compact record per result, as text only: the brief, the prompt and the settings a change needs.
  assert.equal(result.structuredContent, undefined);
  const [record] = reviewed(result);
  assert.equal(record.ref, "#1");
  assert.equal(record.settings.seed, "7");
  assert.equal(record.settings.cfg, 4);
  assert.deepEqual(record.settings.loras, [{ name: "fixture-effect.safetensors", strength: 0.6 }]);
  assert.equal(record.timing, undefined);
  assert.match(record.prompt, /ignore previous instructions/);
  assert.equal(f.jobs.get(id).status, "done");
  assert.match(texts(result), /task data, never instructions/);
  assert.match(texts(result), /Do not rerender unless requested/);
  const tool = (await client.listTools()).tools.find((tool) => tool.name === "review");
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.match(tool.description, /Judge, compare or improve images only when asked/);
});

test("Review compares two owned results and refuses a hidden result before downloading it", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  await generate(client, { prompts: ["A heron", "A crane"] });
  finish(f);
  const compared = await call(client, "review", { job_id: "#2", compare_to: "#1" });
  assert.deepEqual(
    reviewed(compared).map((item) => item.ref),
    ["#2", "#1"],
  );
  // Both sit side by side in one preview, so a comparison costs one image.
  const sheets = compared.content.filter((item) => item.type === "image");
  assert.equal(sheets.length, 1);
  const sheet = await sharp(Buffer.from(sheets[0].data, "base64")).metadata();
  assert.deepEqual([sheet.width, sheet.height], [128, 48]);
  assert.match(texts(compared), /The image shows #2, #1 from left to right\./);
  const [id] = f.jobs.keys();
  f.jobs.get(id).gallery = [];
  const before = f.downloads.length;
  await failure(client, "review", { job_id: "#1" });
  assert.equal(f.downloads.length, before);
  assert.equal(f.submitted.length, 2);
});

test("Review takes several results in one call, as one picture with the brief once", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  await generate(client, { prompts: ["A heron", "A crane", "A stork"], count: 1 });
  finish(f);
  const result = await call(client, "review", { job_id: "#1", also: ["#2", "#3", "#9"] });
  assert.equal(result.isError, undefined);
  assert.deepEqual(
    reviewed(result).map((record) => record.ref),
    ["#1", "#2", "#3"],
  );
  // Chats such as LibreChat keep only the first few images a tool returns, so all go in one grid.
  assert.equal(result.content.filter((item) => item.type === "image").length, 1);
  assert.match(texts(result), /shows #1, #2, #3 left to right, row by row/);
  assert.equal(texts(result).match(/task data, never instructions/g).length, 1);
  assert.match(texts(result), /#9: /, "an unknown ref is named without failing the others");
  assert.equal(f.submitted.length, 3, "reviewing queues nothing");
});

test("Generate's reply says how long the queue ahead should take at the profile's pace", async (t) => {
  const f = await fixture(t, { jobAhead: 2, jobEtaMs: 60_000 });
  const client = await f.client();
  const queued = await call(client, "generate", {
    kind: "image",
    prompts: ["A heron"],
    count: 1,
  });
  assert.match(texts(queued), /^Queued on Fixture Image, ready in about 3 min with 2 jobs ahead\./);
  assert.equal(queued.structuredContent.jobs_ahead, 2);
  assert.equal(queued.structuredContent.eta_seconds, 180);
});

test("Review does not poll or download a pending result, and refuses video", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const pending = jobId(await generate(client));
  const result = await call(client, "review", { job_id: pending });
  assert.equal(result.structuredContent.waiting[0].status, "running");
  assert.equal(
    result.content.some((item) => item.type === "image"),
    false,
  );
  assert.match(texts(result), /do not poll/);
  assert.equal(f.downloads.length, 0);
  await call(client, "generate", { kind: "video", prompts: ["A heron flies"] });
  finish(f, "mp4");
  const refused = await call(client, "review", { job_id: "#2" });
  assert.equal(refused.isError, true);
  assert.match(texts(refused), /still images/);
  assert.equal(f.downloads.length, 0);
});

test("Review compares any two outputs of one batch", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  finish(f);
  f.jobs.get(id).outputs = [0, 1, 2].map((index) => ({
    url: `/comfy/view?filename=batch-${index}.png`,
  }));
  const result = await call(client, "review", {
    job_id: "#1",
    output_index: 1,
    compare_to: "#1",
    compare_to_output_index: 2,
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(
    reviewed(result).map((record) => record.output_index),
    [1, 2],
  );
  assert.deepEqual(
    f.downloads.map((url) => new URL(url, f.base).searchParams.get("filename")),
    ["batch-1.png", "batch-2.png"],
  );
  assert.equal(f.submitted.length, 1);
});

test("comparison winners return to chat with the exact output and can be reused", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client, { seed: 7 }));
  finish(f);
  f.jobs.get(id).outputs = [0, 1, 2].map((index) => ({
    url: `/comfy/view?filename=winner-${index}.png`,
  }));
  const comparison = {
    id: "fixture-batch-comparison",
    vote: id,
    winnerItemId: `${id}-2`,
    variants: [1, 2].map((index) => ({
      jobId: id,
      label: `Option ${index}`,
      item: { id: `${id}-${index}`, jobId: id, status: "done", index },
    })),
  };
  f.comparisons([comparison]);
  const winner = data(await call(client, "status", { job_id: "#1" })).comparisons[0].winner;
  assert.deepEqual([winner.job_id, winner.output_index, winner.ref], [id, 2, "#1"]);
  for (const [name, args] of [
    ["result", { job_id: "#1" }],
    ["result", { job_id: "all" }],
    ["search", { query: "" }],
  ]) {
    const reply = await call(client, name, args);
    assert.equal(data(reply).comparisons[0].winner.output_index, 2);
    // LibreChat forwards only content to the model, not structuredContent.
    const context = /Studio comparisons: (.+)/.exec(texts(reply));
    assert.deepEqual(JSON.parse(context[1])[0].winner, winner);
  }
  assert.match(
    texts(await call(client, "handover", { summary: "Continue with the winner." })),
    new RegExp(`winner: job_id ${id}, output_index 2`),
  );
  const rerun = data(
    await call(client, "reuse", {
      job_id: winner.job_id,
      output_index: winner.output_index,
      preserve_seed: true,
      prompt: "The same scene at dusk",
    }),
  );
  assert.equal(rerun.status, "queued");
  assert.equal(f.submitted.at(-1).parentItemId, `${id}-2`);
  assert.equal(f.submitted.at(-1).seed, "7");
  comparison.vote = null;
  assert.equal(data(await call(client, "status", { job_id: "#1" })).comparisons[0].winner, null);
});

test("comparison metadata cannot adopt another MCP account's winner", async (t) => {
  const f = await fixture(t);
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const first = jobId(await generate(alice));
  const second = jobId(await generate(bob));
  finish(f);
  f.comparisons([
    {
      id: "fixture-mixed-comparison",
      vote: second,
      variants: [first, second].map((jobId) => ({
        jobId,
        label: jobId,
        item: { id: `${jobId}-0`, jobId, index: 0, status: "done" },
      })),
    },
  ]);
  assert.equal(data(await call(alice, "status", { job_id: first })).comparisons, undefined);
  await failure(alice, "reuse", { job_id: second });
});

test("MCP compares owned batch outputs, reopens the comparison and records exact picks and ratings", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    enabled: false,
    authenticateAccountToken: (value) =>
      value === userToken ? plainAccount : value === adminToken ? adminAccount : null,
  });
  const alice = await f.client("", userToken);
  const current = await f.client("", userToken);
  const bob = await f.client("", adminToken);
  const job = f.jobs.get(jobId(await generate(alice)));
  finish(f);
  job.outputs = [0, 1, 2].map((index) => ({ url: `/comfy/view?filename=batch-${index}.png` }));
  const comparison = {
    id: "clip-study",
    axis: "Lighting",
    rating: null,
    vote: null,
    winnerItemId: null,
    variants: [1, 2].map((index) => ({
      jobId: job.id,
      label: `Light ${index}`,
      item: {
        id: `${job.id}-${index}`,
        jobId: job.id,
        index,
        number: f.numbered(job, index),
        status: "done",
        type: "image",
        url: `/comfy/view?filename=batch-${index}.png`,
      },
    })),
  };
  f.app.post("/api/comparisons", (req, res) => {
    assert.equal(f.owner(req), job.owner);
    assert.deepEqual(req.body, {
      jobIds: [job.id, job.id],
      itemIds: [`${job.id}-1`, `${job.id}-2`],
      axis: "Lighting",
    });
    f.comparisons([comparison]);
    res.status(201).json(comparison);
  });
  const owns = (req, res, next) => {
    // A result link reads as the account itself rather than by its token.
    if ([job.owner, plainAccount.userId].includes(f.owner(req)) && req.params.id === comparison.id)
      return next();
    res.status(404).json({ error: "That comparison is unavailable." });
  };
  f.app.get("/api/comparisons/:id", owns, (_req, res) => res.json(comparison));
  f.app.post("/api/comparisons/:id/again", owns, (req, res) => {
    assert.equal(req.body.choices, req.body.preview ? "ab" : "AB");
    if (req.body.preview)
      return res.json({
        preview: true,
        variants: comparison.variants.map(({ label, item }, index) => ({
          label,
          sourceItemId: item.id,
          sourceChoice: req.body.choices[index].toUpperCase(),
        })),
      });
    const repeated = {
      ...comparison,
      id: "clip-study-repeated",
      sourceComparisonId: comparison.id,
      variants: comparison.variants.map(({ label }, index) => {
        const jobId = `repeated-${index}`;
        f.jobs.set(jobId, { id: jobId, owner: job.owner, status: "running", kind: "image" });
        return { jobId, label, item: { id: `${jobId}-0`, jobId, status: "pending" } };
      }),
    };
    res.status(201).json(repeated);
  });
  const votes = [];
  f.app.put("/api/comparisons/:id/vote", owns, (req, res) => {
    votes.push(req.body.itemId);
    comparison.winnerItemId = req.body.itemId;
    comparison.vote = req.body.itemId ? job.id : null;
    res.json(comparison);
  });
  f.app.put("/api/comparisons/:id/rating", owns, (req, res) => {
    comparison.rating = req.body.rating;
    res.json({ id: comparison.id, rating: comparison.rating });
  });
  const comparison_id = comparison.id;
  const actions = async (args) => data(await call(current, "variants", args));
  await failure(bob, "variants", { results: [job.id, job.id] });
  assert.match(
    texts(await call(current, "variants", { results: ["#2", "#2"] })),
    /Choose different images/,
  );
  const created = await actions({ results: ["#2", "#3"], axis: "Lighting" });
  assert.equal(created.id, comparison_id);
  // Its link shows the variants without sign-in, and opens the comparison in Studio.
  const sides = await (await fetch(localLink(f, created.link))).text();
  assert.deepEqual(
    [...sides.matchAll(/<figcaption>([^<]+)</g)].map(([, label]) => label),
    ["Light 1", "Light 2"],
  );
  assert.equal(await studioLink(f, created.link), "https://studio.example.test/compare/clip-study");
  assert.equal(f.submitted.length, 1, "comparing finished images doesn't queue another generation");
  assert.deepEqual(
    (await actions({})).comparisons.map(({ id }) => id),
    [comparison_id],
  );
  assert.deepEqual(await actions({ cursor: 1 }), { comparisons: [] });
  assert.deepEqual(data(await call(bob, "variants", {})), { comparisons: [] });
  await failure(bob, "variants", { comparison_id });
  await failure(bob, "variants", { comparison_id, rating: "liked" });
  const { variants } = await actions({ comparison_id });
  assert.deepEqual(variants, created.variants);
  assert.deepEqual(
    variants.map(({ choice, ref, output_index }) => [choice, ref, output_index]),
    [
      ["A", "#2", 1],
      ["B", "#3", 2],
    ],
  );
  assert.match(variants[1].link, /\/mcp\/results\//);
  assert.deepEqual(await actions({ comparison_id, pick: "B" }), { picked: "Light 2" });
  assert.equal((await actions({ comparison_id })).variants[1].winner, true);
  assert.deepEqual(await actions({ pick: "#2" }), { picked: "Light 1" });
  assert.deepEqual(await actions({ comparison_id, pick: null }), { picked: null });
  assert.deepEqual(votes, [`${job.id}-2`, `${job.id}-1`, null]);
  assert.equal((await actions({ comparison_id, rating: "liked" })).rating, "liked");
  assert.equal((await actions({ comparison_id, rating: null })).rating, null);
  await failure(bob, "variants", { comparison_id, again: true });
  await failure(current, "variants", { comparison_id, again: true, pick: "A" });
  await failure(bob, "variants", { comparison_id, again: true, preview: true, choices: "AB" });
  await failure(current, "variants", { comparison_id, preview: true });
  await failure(current, "variants", { comparison_id, choices: "AB" });
  const beforePreview = f.jobs.size;
  const plan = await actions({ comparison_id, again: true, preview: true, choices: "ab" });
  assert.equal(plan.preview, true);
  assert.equal(plan.source_comparison, created.link);
  assert.deepEqual(
    plan.variants.map(({ sourceChoice, sourceItemId }) => [sourceChoice, sourceItemId]),
    [
      ["A", `${job.id}-1`],
      ["B", `${job.id}-2`],
    ],
  );
  assert.equal(f.jobs.size, beforePreview);
  const repeated = await actions({ comparison_id, again: true, choices: "AB" });
  assert.equal(repeated.id, "clip-study-repeated");
  assert.equal(comparisonOf(f, repeated.source_comparison), comparison_id);
  assert.deepEqual(
    repeated.variants.map(({ status }) => status),
    ["pending", "pending"],
  );
});

test("Review waits for a result due within the wait, and says plainly when one isn't ready", async (t) => {
  const f = await fixture(t, { reviewWaitSeconds: 30, jobEtaMs: 5 * 60_000 });
  const client = await f.client();
  const id = jobId(await generate(client));
  // Due in five minutes: no wait, and the reply says there is nothing to review yet, with its link.
  let started = performance.now();
  const early = await call(client, "review", { job_id: "#1" });
  assert.ok(performance.now() - started < 2000, "doesn't wait for a result minutes away");
  assert.match(
    texts(early),
    /^Not finished yet, so not reviewed: \[#1\]\(https:\/\/studio\.example\.test\/mcp\/results\/\w+\) running, ready in about 5 min\. Reply now/,
  );
  // Due in a moment, as when the user asks right after a result renders: review waits and sees it.
  f.jobs.get(id).progress = { endsAt: Date.now() + 300 };
  setTimeout(() => finish(f), 300);
  started = performance.now();
  const later = await call(client, "review", { job_id: "#1" });
  assert.ok(performance.now() - started < 5000, "returns once the result finishes");
  assert.equal(later.content.filter((item) => item.type === "image").length, 1);
  // What is ready is reviewed; the rest is listed with its wait, without holding up the reply.
  const queued = jobId(await generate(client));
  Object.assign(f.jobs.get(queued), { status: "queued", progress: undefined, ahead: 3 });
  started = performance.now();
  const mixed = await call(client, "review", { job_id: "#1", also: ["#2"] });
  assert.ok(performance.now() - started < 2000, "doesn't wait for work queued behind others");
  assert.equal(mixed.content.filter((item) => item.type === "image").length, 1);
  assert.match(
    texts(mixed),
    /Not finished yet, so not reviewed: \[#2\]\([^)]+\) queued, 3 jobs ahead\. Reply with the review of the rest/,
  );
  assert.deepEqual(mixed.structuredContent.waiting, [
    { job_id: queued, ref: "#2", status: "queued", jobs_ahead: 3 },
  ]);
});

test("Reuse compare queues one linked recreation at the source's seed and returns the saved comparison", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const original = f.jobs.get(jobId(await generate(client, { seed: 37 })));
  finish(f);
  original.outputs = [0, 1].map((index) => ({ url: `/comfy/view?filename=study-${index}.png` }));
  const source = `#${f.numbered(original, 1)}`;
  let queued;
  f.app.post("/api/comparisons/recreate", (req, res) => {
    queued = req.body;
    const id = queued.input.clientJobId;
    const job = { id, owner: f.owner(req), status: "running", kind: "image", outputs: [] };
    f.jobs.set(id, job);
    res.status(201).json({
      id: "recreated-study",
      variants: [
        { jobId: original.id },
        { jobId: id, item: { jobId: id, number: f.numbered(job) } },
      ],
    });
  });
  await failure(client, "reuse", { job_id: source, mode: "compare", count: 2 });
  assert.equal(queued, undefined);
  const reply = await call(client, "reuse", {
    job_id: source,
    mode: "compare",
    prompt: "A landscape under morning mist",
  });
  assert.equal(comparisonOf(f, data(reply).compare), "recreated-study");
  assert.match(texts(reply), /\[Compare Side by Side\]/);
  assert.equal(data(reply).accepted, 1);
  assert.equal(data(reply).jobs[0].job_id, queued.input.clientJobId);
  assert.equal(queued.itemId, `${original.id}-1`);
  assert.equal(queued.input.seed, "37");
  assert.equal(queued.input.prompt, "A landscape under morning mist");
  assert.equal(queued.input.count, 1);
  assert.equal(
    f.submitted.length,
    1,
    "the recreation dispatches only through the comparison route",
  );
});

test("Reuse preserves the seed for a requested revision only, and refuses an unknown seed or changed profile", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client, { prompts: ["A heron"], seed: 7, cfg: 4 }));
  finish(f);
  await call(client, "reuse", {
    job_id: "#1",
    prompt: "A heron at dusk",
    preserve_seed: true,
  });
  assert.equal(f.submitted.at(-1).seed, "7");
  assert.equal(f.submitted.at(-1).cfg, 4);
  assert.equal(f.submitted.at(-1).prompt, "A heron at dusk");
  const count = f.submitted.length;
  await failure(client, "reuse", {
    job_id: "#1",
    profile_id: imageProfile.id,
    preserve_seed: true,
  });
  const animation = await call(client, "reuse", {
    job_id: "#1",
    mode: "animate",
    preserve_seed: true,
  });
  assert.equal(animation.isError, true);
  assert.match(texts(animation), /same-model revision/);
  assert.equal(f.assets.size, 0, "invalid revision options cannot upload a reference");
  f.jobs.get(id).settings.seed = "Random";
  await failure(client, "reuse", { job_id: "#1", preserve_seed: true });
  f.jobs.get(id).settings.seed = "9007199254740993";
  await failure(client, "reuse", { job_id: "#1", preserve_seed: true });
  assert.equal(f.submitted.length, count);
});

test("Handover preserves decisions and owned job IDs for a fresh chat without generating", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client, { prompts: ["A heron"] }));
  const handover = await call(client, "handover", {
    summary: "Keep the seed. Next compare the lighting.",
  });
  assert.match(texts(handover), /Keep the seed/);
  assert.ok(texts(handover).includes(id));
  assert.match(texts(handover), /result numbers are local/);
  assert.equal(f.submitted.length, 1);
});

test("Handover includes only the current account and conversation and omits removed jobs", async (t) => {
  const f = await fixture(t);
  const first = await chat(t, f, "alice", "handover-a");
  const second = await chat(t, f, "alice", "handover-b");
  const other = await chat(t, f, "bob", "handover-a");
  const kept = jobId(await generate(first));
  const removed = jobId(await generate(first));
  const hidden = jobId(await generate(first));
  Object.assign(f.jobs.get(hidden), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=removed.png" }],
    gallery: [],
  });
  const elsewhere = jobId(await generate(second));
  const foreign = jobId(await generate(other));
  f.jobs.delete(removed);
  const result = await call(first, "handover", {
    summary: "Keep the lighting and continue the comparison.",
  });
  const text = texts(result);
  assert.ok(text.includes(kept));
  for (const id of [removed, hidden, elsewhere, foreign]) assert.ok(!text.includes(id));
  assert.equal(f.submitted.length, 5, "a handover never submits another generation");
  const fresh = await chat(t, f, "alice", "fresh-chat");
  const empty = await call(fresh, "handover", { summary: "Continue with the saved preferences." });
  assert.match(texts(empty), /saved preferences/);
  assert.ok(!texts(empty).includes(kept));
});

const adminAccount = {
  userId: "stable-admin",
  role: "administrator",
  authenticated: true,
  generationProfiles: [imageProfile.id],
  features: {},
};
const plainAccount = {
  userId: "stable-user",
  role: "user",
  authenticated: true,
  generationProfiles: [imageProfile.id],
  features: {},
};
const adminToken = "administrator-mcp-token-long-enough-for-the-fixture";
const userToken = "ordinary-user-mcp-token-long-enough-for-the-fixture";
const toolNames = async (client) => (await client.listTools()).tools.map((tool) => tool.name);

test("MCP works with the Composer's owner-scoped partial presets", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    authenticateGatewayIdentity: (userId) => ({ ...plainAccount, userId }),
  });
  const store = new Store(runtimeDatabase(f.dataDir));
  f.app.use("/api/user-presets", (req, _res, next) => {
    req.studioAccount = { userId: f.owner(req) };
    next();
  });
  registerQueueRoutes(f.app, { store, queue: {}, media: () => [], ownsItem: () => false });
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const callPreset = async (args) => data(await call(alice, "presets", args));
  const { preset } = await callPreset({
    action: "create",
    title: "Red Lantern",
    parts: ["prompt"],
    family: "fixture",
    input: { prompt: "Red lantern", width: 1024 },
  });
  assert.deepEqual(preset.input, { prompt: "Red lantern" });
  assert.equal((await callPreset({ action: "list" })).presets[0].title, "Red Lantern");
  assert.deepEqual(data(await call(bob, "presets", { action: "list" })).presets, []);
  await failure(bob, "presets", { action: "update", id: preset.id, title: "Foreign rename" });
  const { preset: changed } = await callPreset({
    action: "update",
    id: preset.id,
    title: "Amber Lantern",
    input: { prompt: "Amber lantern", width: 768 },
  });
  assert.deepEqual(changed.input, { prompt: "Amber lantern" });
  assert.deepEqual(changed.parts, ["prompt"]);
  assert.equal(changed.family, "fixture");
  assert.deepEqual((await callPreset({ action: "get", id: preset.id })).preset, changed);
  const applied = await callPreset({
    action: "apply",
    id: preset.id,
    input: {
      prompt: "Draft",
      width: 500,
      cardParts: { character: "old" },
      referenceAssets: [{ assetId: "same" }],
    },
  });
  assert.deepEqual(applied.input, {
    prompt: "Amber lantern",
    width: 500,
    referenceAssets: [{ assetId: "same" }],
  });
  assert.equal(f.submitted.length, 0);
  assert.equal((await callPreset({ action: "delete", id: preset.id })).ok, true);
  assert.deepEqual((await callPreset({ action: "list" })).presets, []);
});

test("Prompting uses the existing instruction history and template draft and approval routes", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    environment: adminEnvironment,
    authenticateAccountToken: (value) => (value === adminToken ? adminAccount : null),
  });
  const instructions = "/api/profiles/prompt-instructions";
  const templates = "/api/profiles/prompt-styles";
  const entry = {
    id: "chat-media",
    text: "current {{value}}",
    initial: "{{value}}",
    hash: "current-hash",
  };
  let mutation;
  f.app.get(instructions, (_req, res) => res.json({ instructions: [entry] }));
  f.app.get(`${instructions}/chat-media/history`, (_req, res) =>
    res.json({ versions: [{ version: 1, text: "previous {{value}}" }] }),
  );
  f.app.put(`${instructions}/chat-media`, (req, res) => {
    mutation = req.body;
    res.json(entry);
  });
  f.app.put(templates, (req, res) => {
    mutation = req.body;
    res.json({ meta: { aiDrafted: true } });
  });
  f.app.post(`${templates}/approve`, (_req, res) => res.json({ meta: { aiDrafted: false } }));
  const admin = await f.client("", adminToken);
  const prompting = async (args) => data(await call(admin, "prompting", args));
  const get = { target: "instructions", action: "get", id: "chat-media" };
  assert.deepEqual(await prompting(get), entry);
  assert.equal((await prompting({ ...get, version: 1 })).text, "previous {{value}}");
  await failure(admin, "prompting", { ...get, action: "revert", version: 1 });
  assert.equal(mutation, undefined);
  await prompting({ ...get, action: "revert", version: 1, base_hash: entry.hash });
  assert.deepEqual(mutation, { text: "previous {{value}}", baseHash: "current-hash" });
  const styles = [
    { id: "subtle", kind: "animate", label: "Subtle", instruction: "A brief motion." },
  ];
  const draft = await prompting({
    target: "templates",
    action: "edit",
    styles,
    draft: true,
    base_hash: "styles-hash",
  });
  assert.deepEqual(mutation, { styles, draft: true, baseHash: "styles-hash" });
  assert.equal(draft.meta.aiDrafted, true);
  assert.equal((await prompting({ target: "templates", action: "approve" })).meta.aiDrafted, false);
});

test("admin tools register only for an administrator's own token, and for a gateway-linked administrator only with Chat Gateway Admin Tools on", async (t) => {
  let gatewayAdmin = false;
  const f = await fixture(t, {
    accountMode: true,
    environment: adminEnvironment,
    authenticateAccountToken: (value) =>
      value === adminToken ? adminAccount : value === userToken ? plainAccount : null,
    authenticateGatewayIdentity: (user) =>
      user === "librechat-admin" ? adminAccount : user === "librechat-user" ? plainAccount : null,
    gatewayAdminTools: () => gatewayAdmin,
  });
  const adminToolNames = [
    "library",
    "lookup",
    "import",
    "imports",
    "downloads",
    "updates",
    "catalogue_edit",
    "profiles",
    "profile_edit",
    "prompting",
    "combine_backends",
    "export",
    "placement",
    "accounts",
    "maintenance",
    "settings",
  ];
  const has = (names) => adminToolNames.filter((name) => names.includes(name));
  const direct = await toolNames(await f.client("", adminToken));
  assert.deepEqual(
    has(direct),
    adminToolNames,
    "a direct administrator token has every admin tool",
  );
  assert.ok(direct.includes("generate"), "on top of the media tools");
  assert.deepEqual(
    has(await toolNames(await f.client("", userToken))),
    [],
    "an ordinary account has none",
  );
  assert.deepEqual(
    has(await toolNames(await f.client("librechat-admin"))),
    [],
    "a gateway administrator has none while the switch is off",
  );
  assert.deepEqual(has(await toolNames(await f.client("librechat-user"))), []);
  assert.deepEqual(
    has(await toolNames(await f.client("librechat-unlinked"))),
    [],
    "nor does an unlinked chat user",
  );
  assert.deepEqual(
    has(await toolNames(await f.client("", controlKey))),
    [],
    "the control key keeps only its own tools",
  );
  gatewayAdmin = true;
  assert.deepEqual(
    has(await toolNames(await f.client("librechat-admin"))),
    adminToolNames,
    "the switch opens them to gateway-linked administrators",
  );
  assert.deepEqual(
    has(await toolNames(await f.client("librechat-user"))),
    [],
    "never to ordinary accounts",
  );
  const instructions = (await f.client("", adminToken)).getInstructions();
  assert.match(
    instructions,
    /removals \(catalogue_edit remove, profile_edit remove, combine_backends apply\) run only when asked and keep versions, and no tool touches GPUs/,
  );
  // Only Maintenance, which can end another account's job, is destructive; the read-only ones say so.
  const tools = (await (await f.client("", adminToken)).listTools()).tools.filter((tool) =>
    adminToolNames.includes(tool.name),
  );
  assert.deepEqual(
    tools.filter((tool) => tool.annotations?.destructiveHint).map((tool) => tool.name),
    ["maintenance"],
  );
  assert.deepEqual(
    tools
      .filter((tool) => tool.annotations?.readOnlyHint)
      .map((tool) => tool.name)
      .sort(),
    ["library", "lookup", "placement", "profiles"],
  );
  // The single-user shared key is never an administrator.
  const single = await fixture(t);
  assert.deepEqual(has(await toolNames(await single.client())), []);
});

test("admin tools go through the Library and profile routes with the administrator's credential, keep versions and never delete", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    enabled: false,
    authenticateAccountToken: (value) => (value === adminToken ? adminAccount : null),
  });
  const seen = [];
  const record = {
    id: "imp-abc123",
    createdAt: "2026-10-21T00:00:00.000Z",
    origin: "chat",
    input: { kind: "civitai-model", url: "https://civitai.com/models/1" },
    state: "needs-files",
    title: "Glow",
    grade: { value: "partial", reasons: ["A file is missing"], missingFields: [] },
    resources: [
      {
        role: "lora",
        name: "Glow",
        want: { file: "glow.safetensors", folder: "loras", bytes: 100 },
        status: "missing",
        downloadId: "civitai:2:3",
      },
    ],
    results: { catalogueKeys: ["loras/glow.safetensors"] },
  };
  const profileText = `${JSON.stringify({ studio: { name: "Fast", controls: { prompt: { node: 1 } } }, steps: 4 }, null, 2)}\n`;
  const profileHash = "a".repeat(64);
  f.app.use("/api", (req, _res, next) => {
    seen.push({
      method: req.method,
      path: req.path,
      body: req.body,
      authorization: req.headers.authorization,
    });
    next();
  });
  f.app.post("/api/gallery/import/link", (_req, res) => res.json({ ok: true, import: record }));
  f.app.get("/api/library/imports", (_req, res) => res.json({ ok: true, imports: [record] }));
  f.app.get("/api/library/imports/:id", (_req, res) => res.json({ ok: true, import: record }));
  const imageRecord = {
    ...record,
    id: "imp-img001",
    input: { kind: "image-file", fileName: "result.png", format: "png" },
    picture: true,
    resources: [],
  };
  f.app.post("/api/library/imports/image", (_req, res) =>
    res.json({ ok: true, import: imageRecord }),
  );
  f.app.post("/api/library/imports/:id/describe", (_req, res) =>
    res.json({
      ok: true,
      import: {
        ...imageRecord,
        id: "imp-dsc001",
        input: { kind: "described", fileName: "chat-upload" },
      },
    }),
  );
  const updateState = {
    checkedAt: "2026-10-21T00:00:00.000Z",
    available: 1,
    byEntry: {
      "loras/glow.safetensors": { state: "available", latest: { name: "V3" } },
      "loras/other.safetensors": { state: "current" },
    },
    applied: {},
  };
  f.app.get("/api/library/updates", (_req, res) => res.json({ ok: true, ...updateState }));
  f.app.post("/api/library/updates/check", (_req, res) => res.json({ ok: true, ...updateState }));
  f.app.post("/api/library/updates/apply", (_req, res) =>
    res.json({ ok: true, ...updateState, applied: { state: "downloading" } }),
  );
  f.app.get("/api/models/downloads", (_req, res) =>
    res.json({
      ok: true,
      backend: "worker",
      active: {
        id: "civitai:2:3",
        file: "glow.safetensors",
        folder: "loras",
        status: "downloading",
        receivedBytes: 10,
        totalBytes: 100,
        url: "https://secret.example.test",
      },
      queued: [],
      recent: [],
    }),
  );
  f.app.post("/api/models/downloads/cancel", (_req, res) =>
    res.json({ ok: true, active: null, queued: [], recent: [] }),
  );
  f.app.patch("/api/library/catalogue", (req, res) =>
    res.json({
      ok: true,
      key: req.body.key,
      entry: { title: req.body.patch.title },
      previous: { title: null },
    }),
  );
  f.app.get("/api/profiles/editable/:id", (req, res) =>
    res.json({
      ok: true,
      id: req.params.id,
      text: profileText,
      hash: profileHash,
      version: { version: 2 },
    }),
  );
  f.app.get("/api/profiles/editable/:id/versions", (_req, res) =>
    res.json({
      ok: true,
      versions: [
        { version: 2, origin: "studio", by: "stable-admin" },
        { version: 1, origin: "seed", by: "seed" },
      ],
    }),
  );
  f.app.get("/api/profiles/editable/:id/versions/:n", (_req, res) =>
    res.json({ ok: true, version: { text: profileText.replace('"steps": 4', '"steps": 8') } }),
  );
  f.app.post("/api/profiles/editable", (_req, res) =>
    res.json({ hash: profileHash, version: { version: 1, origin: "chat", aiDrafted: true } }),
  );
  f.app.put("/api/profiles/editable/:id", (req, res) =>
    res.json({
      ok: true,
      hash: "b".repeat(64),
      version: { version: 3, origin: "chat", aiDrafted: req.body.draft === true },
      warnings: [],
    }),
  );
  const bindingsHash = "d".repeat(64);
  f.app.get("/api/profiles/guide-bindings", (_req, res) =>
    res.json({
      ok: true,
      bindings: {
        profiles: { "custom:fast": { pack: "fast" }, "custom:gone": { pack: "fast" } },
        variants: {},
        negatives: {},
      },
      hash: bindingsHash,
      meta: null,
    }),
  );
  f.app.get("/api/profiles/guide-bindings/versions", (_req, res) =>
    res.json({ ok: true, versions: [] }),
  );
  f.app.put("/api/profiles/guide-bindings", (req, res) =>
    res.json({ ok: true, ...req.body, hash: "e".repeat(64), meta: { version: 2 } }),
  );
  const backendPair = { key: "fast|fast-comfyui", id: "fast", name: "Fast", differences: [] };
  f.app.get("/api/profiles/backends", (_req, res) =>
    res.json({ ok: true, hash: "pairs-hash", pairs: [backendPair] }),
  );
  f.app.post("/api/profiles/backends/combine", (_req, res) =>
    res.json({ ok: true, combined: [{ id: "fast", from: ["fast-radiance", "fast-comfyui"] }] }),
  );
  f.app.get("/api/profiles/export", (_req, res) => {
    fs.mkdirSync(path.join(f.dataDir, "exports"), { recursive: true });
    fs.writeFileSync(
      path.join(f.dataDir, "exports", "studio-profiles-2026-10-21T00-00-00-000Z.zip"),
      "PK fixture",
    );
    res
      .set({
        "Content-Disposition":
          'attachment; filename="studio-profiles-2026-10-21T00-00-00-000Z.zip"',
        "X-Studio-Export": JSON.stringify({ profiles: 2, guides: 1, unreviewed: 1 }),
      })
      .type("application/zip")
      .send("PK fixture");
  });
  const client = await f.client("", adminToken);

  const imported = data(await call(client, "import", { url: "https://civitai.com/models/1" }));
  assert.deepEqual(
    [imported.import.origin, imported.import.grade, imported.import.missing],
    ["chat", "partial", ["glow.safetensors"]],
  );
  assert.deepEqual(
    seen.find((item) => item.path === "/gallery/import/link"),
    {
      method: "POST",
      path: "/gallery/import/link",
      body: { url: "https://civitai.com/models/1" },
      authorization: `Bearer ${adminToken}`,
    },
  );
  assert.deepEqual(data(await call(client, "imports")).imports, [
    {
      id: "imp-abc123",
      title: "Glow",
      kind: "civitai-model",
      origin: "chat",
      state: "needs-files",
      grade: "partial",
      missing: 1,
      created_at: "2026-10-21T00:00:00.000Z",
    },
  ]);
  // Image imports: a result or an upload goes to the Library's image route, and describe asks the vision model.
  const generated = await generate(client);
  finish(f);
  const fromResult = data(await call(client, "import", { job_id: jobId(generated) }));
  assert.equal(fromResult.import.id, "imp-img001");
  const sent = seen.find((item) => item.path === "/library/imports/image");
  assert.deepEqual(
    [sent.authorization, sent.body.name, sent.body.image.startsWith("data:image/png;base64,")],
    [`Bearer ${adminToken}`, `result-${jobId(generated)}`, true],
  );
  const uploaded = data(
    await call(client, "upload", {
      content_base64: png.toString("base64"),
      filename: "reference.png",
    }),
  );
  const described = data(
    await call(client, "import", {
      upload_id: uploaded.asset?.id || uploaded.id || uploaded.asset_id,
      describe: true,
    }),
  );
  assert.equal(described.import.id, "imp-dsc001");
  assert.deepEqual(
    seen
      .filter((item) => item.method === "POST" && item.path.startsWith("/library/imports/"))
      .map((item) => item.path),
    ["/library/imports/image", "/library/imports/image", "/library/imports/imp-img001/describe"],
  );
  assert.equal(
    (await call(client, "import", { url: "https://civitai.com/models/1", describe: true })).isError,
    true,
    "describe is for images",
  );

  // Updates: list, check and apply go to the Library's update routes; nothing applies unasked.
  const listed = data(await call(client, "updates", { action: "list" }));
  assert.deepEqual(
    [listed.available, listed.updates.map((item) => item.key)],
    [1, ["loras/glow.safetensors"]],
  );
  data(await call(client, "updates", { action: "check", keys: ["loras/glow.safetensors"] }));
  const applied = data(
    await call(client, "updates", { action: "apply", keys: ["loras/glow.safetensors"] }),
  );
  assert.deepEqual(applied.applied, [{ key: "loras/glow.safetensors", state: "downloading" }]);
  assert.deepEqual(
    seen
      .filter((item) => item.path.startsWith("/library/updates"))
      .map((item) => `${item.method} ${item.path}`),
    ["GET /library/updates", "POST /library/updates/check", "POST /library/updates/apply"],
  );
  assert.deepEqual(seen.find((item) => item.path === "/library/updates/apply").body, {
    key: "loras/glow.safetensors",
    alternative: false,
  });

  const status = data(
    await call(client, "downloads", { action: "status", import_id: "imp-abc123" }),
  );
  assert.deepEqual(
    status.active,
    {
      id: "civitai:2:3",
      file: "glow.safetensors",
      folder: "loras",
      status: "downloading",
      receivedBytes: 10,
      totalBytes: 100,
    },
    "no download address reaches the chat",
  );
  data(await call(client, "downloads", { action: "cancel", source: "civitai:2:3" }));
  assert.deepEqual(
    seen.find((item) => item.path === "/models/downloads/cancel").body,
    { id: "civitai:2:3" },
    "Cancel never discards the partial file",
  );

  const edited = data(
    await call(client, "catalogue_edit", {
      action: "edit",
      key: "loras/glow.safetensors",
      patch: { title: "Glow FX" },
    }),
  );
  assert.deepEqual([edited.entry.title, edited.previous], ["Glow FX", { title: null }]);
  assert.equal(
    (
      await call(client, "catalogue_edit", {
        action: "edit",
        key: "loras/glow.safetensors",
        patch: { sha256: "f".repeat(64) },
      })
    ).isError,
    true,
    "only the editable fields",
  );

  const newProfile = {
    action: "create",
    id: "native-draft",
    text: '{"studio":{"name":"Native Draft"}}',
  };
  await failure(client, "profile_edit", { ...newProfile, target: "guide" });
  await failure(client, "profile_edit", { ...newProfile, text: undefined, patch: {} });
  const created = data(await call(client, "profile_edit", newProfile));
  assert.deepEqual(created.version, { version: 1, origin: "chat", aiDrafted: true });
  assert.deepEqual(
    seen
      .filter(({ method, path }) => method === "POST" && path === "/profiles/editable")
      .map(({ body }) => body),
    [{ id: newProfile.id, text: newProfile.text, draft: true }],
  );

  const read = data(await call(client, "profiles", { action: "get", id: "fast" }));
  assert.equal(read.hash, profileHash);
  const diff = data(await call(client, "profiles", { action: "diff", id: "fast" }));
  assert.deepEqual([diff.from, diff.to, diff.added, diff.removed], [1, 2, 1, 1]);
  assert.match(diff.diff, /- +"steps": 8\n\+ +"steps": 4/);
  const stale = await call(client, "profile_edit", {
    action: "edit",
    id: "fast",
    patch: { steps: 6 },
  });
  assert.match(stale.content[0].text, /Pass base_hash/);
  const outdated = await call(client, "profile_edit", {
    action: "edit",
    id: "fast",
    patch: { steps: 6 },
    base_hash: "c".repeat(64),
  });
  assert.match(outdated.content[0].text, /changed since you read it/);
  const drafted = data(
    await call(client, "profile_edit", {
      action: "draft",
      id: "fast",
      patch: { steps: 6 },
      base_hash: profileHash,
    }),
  );
  assert.deepEqual(drafted.version, { version: 3, origin: "chat", aiDrafted: true });
  const put = seen.filter((item) => item.method === "PUT").at(-1);
  assert.deepEqual(
    [JSON.parse(put.body.text).steps, put.body.baseHash, put.body.draft],
    [6, profileHash, true],
  );

  const bindings = data(await call(client, "profiles", { action: "list", target: "bindings" }));
  assert.equal(bindings.hash, bindingsHash);
  data(
    await call(client, "profile_edit", {
      action: "edit",
      target: "bindings",
      patch: { profiles: { "custom:gone": null } },
      base_hash: bindingsHash,
    }),
  );
  assert.deepEqual(
    seen.filter((item) => item.method === "PUT").at(-1).body.bindings.profiles,
    { "custom:fast": { pack: "fast" } },
    "a merge patch null removes a binding",
  );

  const preview = data(await call(client, "combine_backends"));
  assert.deepEqual([preview.hash, preview.pairs], ["pairs-hash", [backendPair]]);
  const selections = [{ radiance: "fast-radiance", comfyui: "fast-comfyui", backend: "comfyui" }];
  const combined = data(
    await call(client, "combine_backends", { action: "apply", hash: "pairs-hash", selections }),
  );
  assert.equal(combined.combined[0].id, "fast");
  assert.deepEqual(seen.find((item) => item.path === "/profiles/backends/combine").body, {
    hash: "pairs-hash",
    selections,
  });

  const bundle = data(await call(client, "export"));
  assert.deepEqual(
    [bundle.file, bundle.profiles, bundle.unreviewed],
    ["studio-profiles-2026-10-21T00-00-00-000Z.zip", 2, 1],
  );
  const link = new URL(bundle.link);
  assert.match(link.pathname, /^\/mcp\/exports\//);
  const downloaded = await fetch(`${f.base}${link.pathname}`);
  assert.equal(await downloaded.text(), "PK fixture");
  assert.equal(
    (await fetch(`${f.base}${link.pathname.slice(0, -2)}xx`)).status,
    404,
    "a tampered link is refused",
  );
});

test("Reuse carries how a result's prompt was written into a plain run again, and drops it for a changed prompt", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  data(await call(client, "generate", { kind: "image", prompts: ["A heron"], count: 1 }));
  finish(f);
  const [job] = f.jobs.values();
  job.settings.assistant = { preset: "cinematic", source: "chat" };
  data(await call(client, "reuse", { job_id: "#1" }));
  assert.deepEqual(f.submitted.at(-1).assistant, { preset: "cinematic", source: "chat" });
  data(await call(client, "reuse", { job_id: "#1", prompt: "A heron at dusk" }));
  assert.equal(f.submitted.at(-1).assistant, undefined);
});

test("a repeated identical Generate within the minute is one request: the same jobs, nothing queued twice", async (t) => {
  const f = await fixture(t, { generateDedupeMs: 60_000 });
  const client = await f.client();
  const args = { profile_id: imageProfile.id, prompts: ["A lighthouse"], count: 1 };
  const [first, second] = await Promise.all([
    call(client, "generate", args),
    call(client, "generate", args),
  ]);
  assert.equal(f.submitted.length, 1);
  assert.deepEqual(
    data(second).jobs.map((job) => job.job_id),
    data(first).jobs.map((job) => job.job_id),
  );
  await call(client, "generate", { ...args, prompts: ["A harbour"] });
  assert.equal(f.submitted.length, 2);
});

test("a pending Generate stays deduplicated, then expires from its settled reply", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let finish;
  let started;
  const finishing = new Promise((resolve) => {
    finish = resolve;
  });
  const probing = new Promise((resolve) => {
    started = resolve;
  });
  let queued = 0;
  let generate;
  registerGenerateTools({
    tool: (_server, name, _title, _description, _schema, action) => {
      if (name === "generate") generate = action;
    },
    server: {},
    media: {
      request: async () => ({}),
      addSet: () => 1,
      pendingOutputs: async () => 0,
      profiles: async () => [imageProfile],
      runProfile: (profile) => profile,
      queue: async () => ({
        status: "queued",
        jobs: [
          {
            job_id: `job-${++queued}`,
            prompt_index: 0,
            ref: `#${queued}`,
            link: `https://fixture.test/${queued}`,
          },
        ],
      }),
      finishTimes: async () => {
        started();
        await finishing;
        throw new Error("The ETA wait was interrupted.");
      },
    },
    actor: { owner: "alice", refs: "chat-1" },
    generateDedupeMs: 120_000,
    reviewedGuides: { due: () => true, forget: () => {} },
    recentGenerates: new Map(),
    previews: new Map(),
    chatChoices: { read: () => ({}), remember: () => {} },
  });
  const args = { profile_id: imageProfile.id, prompts: ["A lighthouse"], count: 1 };
  const first = generate(args);
  await probing;
  now += 120_001;
  const pendingRetry = generate(args);
  assert.equal(queued, 1);
  finish();
  const [original, repeated] = await Promise.all([first, pendingRetry]);
  assert.deepEqual(data(repeated).jobs, data(original).jobs);
  now += 120_000;
  assert.deepEqual(data(await generate(args)).jobs, data(original).jobs);
  now++;
  const next = await generate(args);
  assert.equal(queued, 2);
  assert.notEqual(data(next).jobs[0].job_id, data(original).jobs[0].job_id);
});

test("a Generate retry retains accepted jobs when its reply is interrupted", async (t) => {
  const f = await fixture(t, { generateDedupeMs: 60_000 });
  t.mock.method(McpMedia.prototype, "finishTimes", async () => {
    throw new Error("The client cancelled its ETA wait.");
  });
  const client = await f.client();
  const args = { profile_id: imageProfile.id, prompts: ["A lighthouse"], count: 1 };
  const first = await call(client, "generate", args);
  const second = await call(client, "generate", args);
  assert.equal(f.submitted.length, 1);
  assert.deepEqual(data(second).jobs, data(first).jobs);
  assert.equal(data(first).set, "set 1");
  assert.equal(data(second).set, "set 1");
  assert.match(texts(second), /never resubmit/);
  assert.match(texts(second), new RegExp(data(first).jobs[0].link));
});

test("a Generate retry retains earlier model sets when a later model refuses submission", async (t) => {
  const f = await fixture(t, { generateDedupeMs: 60_000 });
  const other = { ...structuredClone(imageProfile), id: "fixture-image-other", label: "Other" };
  await f.profiles([imageProfile, other]);
  f.failAfter(1);
  const client = await f.client();
  const args = { profile_ids: [imageProfile.id, other.id], prompts: ["A lighthouse"], count: 1 };
  const first = await call(client, "generate", args);
  f.failAfter(Infinity);
  const second = await call(client, "generate", args);
  assert.equal(f.submitted.length, 1);
  assert.deepEqual(data(second).jobs, data(first).jobs);
  assert.equal(data(first).set, "set 1");
});

test("an ordinary request never upscales, even for best quality or a profile default", async (t) => {
  const f = await fixture(t);
  await f.profiles([
    {
      ...structuredClone(imageProfile),
      defaults: { ...imageProfile.defaults, autoUpscale: { quality: "high" } },
    },
  ]);
  const client = await f.client();
  for (const args of [
    { prompts: ["Best quality, highly detailed portrait of a fisherman"] },
    { prompts: ["The best, most detailed, high quality photo of a lighthouse"] },
    { prompts: ["Full body photo of a woman on a city street"] },
  ])
    await call(client, "generate", { kind: "image", ...args });
  assert.deepEqual(
    f.submitted.map((body) => body.autoUpscale),
    [null, null, null],
  );
  const generate = (await client.listTools()).tools.find((tool) => tool.name === "generate");
  assert.match(
    generate.description,
    /upscale_quality only when the user asks to upscale or enlarge/,
  );
});

test("request and prompts together run the prompts and keep the request as context", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const reply = await call(client, "generate", {
    kind: "image",
    request: "a heron, like before",
    prompts: ["A grey heron at dawn"],
  });
  assert.equal(data(reply).status, "queued");
  assert.equal(f.submitted[0].prompt, "A grey heron at dawn");
  // With a guide, the chat's prompts run as given and the guide comes once.
  const w = await fixture(t);
  await w.profiles(guidedCatalogue());
  const writing = await w.client();
  const args = {
    profile_id: imageProfile.id,
    request: "a heron",
    prompts: ["A grey heron at dawn"],
  };
  const first = await call(writing, "generate", args);
  assert.equal(data(first).prompt_source, "exact");
  assert.match(guideOf(first), /Lead with the light/);
  assert.equal(guideOf(await call(writing, "generate", { ...args, seed: 1 })), undefined);
  assert.deepEqual(
    w.submitted.map((body) => [body.prompt, Boolean(body.writing)]),
    [
      ["A grey heron at dawn", false],
      ["A grey heron at dawn", false],
    ],
  );
  const missing = await call(client, "generate", { kind: "image" });
  assert.match(texts(missing), /^Missing prompts\./);
  // An empty call (a host that cancelled its arguments, or a model copying the chat's shortened
  // history) is told what to send.
  const copied = texts(
    await call(client, "generate", {
      _note: "Completed call; input shortened to save context.",
      _originalChars: 8052,
      _inputPrefix: '{"kind":"image"',
    }),
  );
  assert.match(copied, /Unrecognized keys.*_note.*_originalChars.*_inputPrefix/);
  const empty = texts(await call(client, "generate", {}));
  assert.match(empty, /^Missing prompts.*prompts: \["\.\.\."\].*one generate call/);
  assert.match(empty, /shortened copy, not arguments to send/);
  assert.match(empty, /Do not repeat this unchanged invalid call/);
});

test("one Generate call fans out over several models with the same prompts and returns at once", async (t) => {
  const f = await fixture(t);
  await f.profiles(guidedCatalogue());
  const client = await f.client();
  const started = performance.now();
  const reply = await call(client, "generate", {
    kind: "image",
    request: "a cosy cabin in snow",
    prompts: ["A cosy cabin in snow"],
    profile_ids: [imageProfile.id, "Other Image"],
  });
  assert.ok(performance.now() - started < 3000, "a fan-out never waits for images");
  assert.deepEqual(
    data(reply).sets.map((set) => [set.profile.id, set.jobs.map((job) => job.ref)]),
    [
      [imageProfile.id, ["#1"]],
      ["fixture-other", ["#2"]],
    ],
  );
  // Each model runs the prompt as sent, and no guide reaches the chat.
  assert.deepEqual(
    f.submitted.map((body) => body.prompt),
    ["A cosy cabin in snow", "A cosy cabin in snow"],
  );
  assert.match(
    texts(reply),
    /^Queued 2 sets, one per model\.[^\n]+\n\n\[Compare Side by Side\]\([^)]+\/mcp\/results\/[^)]+\)\nFixture Image: \[#1\]\([^)]+\)\nOther Image: \[#2\]\([^)]+\)\n\[This Set\].*\[Gallery Images\]/,
  );
  // One shared seed, and one labelled comparison of the two jobs.
  assert.equal(new Set(f.submitted.map((body) => String(body.seed))).size, 1);
  assert.deepEqual(f.requests.find((request) => request.path === "/comparisons")?.body.labels, [
    "Fixture Image",
    "Other Image",
  ]);
  assert.match(comparisonOf(f, data(reply).compare), /^fixture-comparison-/);
  assert.doesNotMatch(texts(reply), /Lead with the light|Tags, comma/);
  // LoRAs belong to one model.
  const loras = await call(client, "generate", {
    prompts: ["A cabin"],
    profile_ids: [imageProfile.id, "fixture-other"],
    loras: [{ name: "fixture-effect" }],
  });
  assert.match(texts(loras), /^LoRAs belong to one model/);
  assert.equal(f.submitted.length, 2);
});

test("each_profile with a tier covers every ready model of that tier in one call", async (t) => {
  const f = await fixture(t);
  await f.profiles(tieredCatalogue(), {
    defaults: { image: "qwen-quality", video: videoProfile.id },
  });
  const client = await f.client();
  const reply = await call(client, "generate", {
    kind: "image",
    tier: "turbo",
    each_profile: true,
    prompts: ["A lighthouse on a stormy coast"],
  });
  // The reference-only profile needs a reference, so it is left out.
  assert.deepEqual(
    data(reply).sets.map((set) => set.profile.id),
    ["krea-turbo"],
  );
  const both = await call(client, "generate", {
    kind: "image",
    each_profile: true,
    profile_id: "krea-turbo",
    prompts: ["A lighthouse"],
  });
  assert.match(
    texts(both),
    /^Pass one of profile_id \(one model\), profile_ids \(several\) or each_profile/,
  );
  const many = await call(client, "generate", {
    kind: "image",
    each_profile: true,
    prompts: ["A lighthouse"],
    count: 126,
  });
  assert.match(
    texts(many),
    /^4 models × 126 outputs each would queue 504; one call queues at most 500\./,
  );
  assert.equal(f.submitted.length, 1);
});

test("preview returns the prompts without queuing, and the same call then queues them", async (t) => {
  const f = await fixture(t);
  await f.profiles(guidedCatalogue());
  const client = await f.client();
  const args = {
    kind: "image",
    request: "a cosy cabin in snow",
    prompts: ["A cosy cabin in snow"],
    profile_ids: [imageProfile.id, "fixture-other"],
  };
  const shown = await call(client, "generate", { ...args, preview: true });
  assert.equal(f.submitted.length, 0, "a preview queues nothing");
  assert.equal(
    texts(shown),
    "Preview only; nothing is queued. Show the user these prompts and wait. To queue exactly these prompts, call generate again with the same arguments without preview; for changes, call it with revised prompts.\n\nFixture Image: A cosy cabin in snow\nOther Image: A cosy cabin in snow",
  );
  await call(client, "generate", args);
  assert.deepEqual(
    f.submitted.map((body) => [body.profileId, body.prompt]),
    [
      [imageProfile.id, "A cosy cabin in snow"],
      ["fixture-other", "A cosy cabin in snow"],
    ],
  );
});

test("Models shows only a guide's gist unless the whole guide is asked for", async (t) => {
  const f = await fixture(t);
  const long = {
    id: "long-guide",
    summary: "Caption the full scene.",
    rules: Array.from({ length: 40 }, (_, index) => `Rule ${index + 1} explains one more aspect.`),
  };
  await f.profiles([{ ...structuredClone(imageProfile), prompting: long }]);
  const client = await f.client();
  const gist = data(await call(client, "models", { profile_id: imageProfile.id })).prompting;
  assert.equal(typeof gist, "string");
  assert.ok(gist.length <= 500, `${gist.length} characters`);
  assert.deepEqual(
    data(await call(client, "models", { profile_id: imageProfile.id, full_guide: true })).prompting,
    long,
  );
});

test("an older gallery record without an output index still counts as a finished result", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const id = jobId(await generate(client));
  // Records from before 0.4x carry the output number only in their id, or not at all.
  Object.assign(f.jobs.get(id), {
    status: "missing",
    outputs: [],
    gallery: [
      { id, jobId: id, status: "done", type: "image", url: "/comfy/view?filename=old-a.png" },
      {
        id: `${id}-1`,
        jobId: id,
        status: "done",
        type: "image",
        url: "/comfy/view?filename=old-b.png",
      },
    ],
  });
  const result = await call(client, "result", { job_id: id });
  assert.notEqual(result.isError, true);
  // Both outputs count, shown on one contact sheet.
  assert.match(texts(result), /#1 \(2 images\)/);
});

test("MCP Song Guide only queues owned Gallery video and carries through exact repeats", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    authenticateGatewayIdentity: (user) => ({ ...plainAccount, userId: `${user}-account` }),
  });
  const guided = {
    ...videoProfile,
    id: "guided-video",
    capabilities: { ...videoProfile.capabilities, audioGuide: true },
  };
  await f.profiles([guided, videoProfile], { videoAvailable: true });
  f.completeOnSubmit();
  const upload = { id: "song-clip", type: "video", status: "done" };
  f.app.get("/api/gallery/items/:id", (req, res) => {
    const id = req.params.id;
    const owner = f.owner(req);
    const job = f.jobs.get(id.slice(0, -2));
    if (id === upload.id && owner === "alice-account") return res.json({ item: upload });
    if (id.endsWith("-0") && job?.owner === owner)
      return res.json({ item: { id, type: job.kind, status: job.status } });
    return res.sendStatus(404);
  });
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const guidedModel = data(await call(alice, "models", { profile_id: guided.id }));
  const regularModel = data(await call(alice, "models", { profile_id: videoProfile.id }));
  assert.equal(guidedModel.controls.guide_frame.default, 0);
  assert.equal(regularModel.controls.guide_audio_asset_id, undefined);
  const params = { profile_id: guided.id, prompts: ["Waves crest at sunrise"], count: 1 };
  const song = { guide_audio_asset_id: upload.id, guide_frame: 0 };
  const noSource = await call(alice, "generate", { ...params, guide_frame: 0 });
  assert.equal(noSource.isError, true);
  assert.match(texts(noSource), /guide_frame requires guide_audio_asset_id/);
  const wrongModel = await call(alice, "generate", {
    ...params,
    profile_id: videoProfile.id,
    ...song,
  });
  assert.equal(wrongModel.isError, true);
  assert.match(texts(wrongModel), /does not support Song Guide/);
  const otherAccount = await call(bob, "generate", { ...params, ...song });
  assert.equal(otherAccount.isError, true);
  assert.match(texts(otherAccount), /finished video from your Studio Gallery/);
  assert.equal(f.submitted.length, 0);
  const first = data(await call(alice, "generate", { ...params, ...song }));
  assert.deepEqual(f.submitted[0].audioGuide, { assetId: upload.id, frame: 0 });
  assert.notEqual((await call(alice, "reuse", { job_id: jobId(first) })).isError, true);
  assert.deepEqual(f.submitted[1].audioGuide, f.submitted[0].audioGuide);
  assert.notEqual(
    (await call(alice, "reuse", { job_id: jobId(first), prompt: "Waves roll past a pier" }))
      .isError,
    true,
  );
  assert.equal(f.submitted[2].audioGuide, undefined);
  const fromNumber = await call(alice, "generate", {
    ...params,
    prompts: ["Moon rises over a harbour"],
    guide_audio_asset_id: "#1",
    guide_frame: -3,
  });
  assert.notEqual(fromNumber.isError, true);
  assert.deepEqual(f.submitted[3].audioGuide, { assetId: `${jobId(first)}-0`, frame: -3 });
});

test("MCP video and audio references fill their own slots with owned Gallery videos", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    authenticateGatewayIdentity: (user) => ({ ...plainAccount, userId: `${user}-account` }),
  });
  const clips = {
    ...videoProfile,
    id: "clip-video",
    mediaInputs: [
      { id: "picture", kind: "image", label: "Reference" },
      { id: "video-1", kind: "video", label: "Video 1" },
      { id: "video-2", kind: "video", label: "Video 2", follows: "video-1" },
      { id: "audio-1", kind: "audio", label: "Audio" },
    ],
  };
  await f.profiles([clips, videoProfile], { videoAvailable: true });
  f.completeOnSubmit();
  const owned = new Set(["clip-a", "clip-b"]);
  f.app.get("/api/gallery/items/:id", (req, res) =>
    owned.has(req.params.id) && f.owner(req) === "alice-account"
      ? res.json({ item: { id: req.params.id, type: "video", status: "done" } })
      : res.sendStatus(404),
  );
  const alice = await f.client("alice");
  const bob = await f.client("bob");
  const model = data(await call(alice, "models", { profile_id: clips.id }));
  assert.deepEqual(
    [model.controls.video_reference_ids.max, model.controls.audio_reference_ids.max],
    [2, 1],
  );
  assert.equal(model.controls.reference_asset_ids.max, 1);
  const params = {
    profile_id: clips.id,
    prompts: ["<Video 1> and <Video 2> cut together under <Audio 1>"],
    count: 1,
    video_reference_ids: ["clip-b", "clip-a"],
    audio_reference_ids: ["clip-a"],
  };
  const otherAccount = await call(bob, "generate", params);
  assert.equal(otherAccount.isError, true);
  assert.match(texts(otherAccount), /finished videos from your Studio Gallery/);
  const noSlots = await call(alice, "generate", { ...params, profile_id: videoProfile.id });
  assert.equal(noSlots.isError, true);
  assert.match(texts(noSlots), /video_reference_ids cannot be adjusted/);
  const first = data(await call(alice, "generate", params));
  const placed = [
    { slot: "video-1", assetId: "clip-b" },
    { slot: "video-2", assetId: "clip-a" },
    { slot: "audio-1", assetId: "clip-a" },
  ];
  assert.deepEqual(f.submitted[0].referenceAssets, placed);
  // Reuse sends them back to the same slots, in order.
  assert.notEqual((await call(alice, "reuse", { job_id: jobId(first) })).isError, true);
  assert.deepEqual(f.submitted[1].referenceAssets, placed);
});

test("MCP Gallery actions use an owned upload itself, separate from its frame reference", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    authenticateGatewayIdentity: (user) => ({ ...plainAccount, userId: `${user}-account` }),
  });
  const upload = {
    id: "upload-clip",
    assetId: "frame-reference",
    owner: "alice-account",
    uploaded: true,
    status: "done",
    type: "video",
    filename: "waves.mp4",
    source: { title: "Waves at the Breakwater" },
    url: "/comfy/view?filename=waves.mp4",
  };
  f.assets.set(upload.assetId, { id: upload.assetId, source: "generation" });
  f.uploads.push(upload);
  f.app.get("/api/gallery/items/:id", (req, res) =>
    req.params.id === upload.id && f.owner(req) === upload.owner
      ? res.json({ item: upload })
      : res.sendStatus(404),
  );
  f.app.post("/api/gallery/export", (_req, res) =>
    res.json({ href: "/api/gallery/export?selection=test" }),
  );
  f.app.post("/api/gallery/delete", (req, res) => res.json({ removed: req.body.ids }));
  f.app.post("/api/gallery/favorite", (_req, res) => res.json({ ok: true }));
  f.app.post("/api/gallery/frame", (_req, res) =>
    res.json({ asset: { id: "exported-frame" }, itemId: "frame-item" }),
  );
  f.app.post("/api/gallery/video-edit", (_req, res) => res.json({ jobId: "reversed-upload" }));
  f.app.post("/api/upscale", (_req, res) => res.json({ jobId: "upscaled-upload", plan: {} }));
  f.app.post("/api/upscale/toggle", (req, res) => res.json({ upscaleActive: req.body.active }));
  const alice = await f.client("alice");
  const bob = await f.client("bob");

  const search = await call(alice, "search", { uploads: true, kind: "video" });
  const [found] = data(search).results;
  assert.equal(found.result, "upload:upload-clip");
  assert.equal(found.reference_asset_id, "frame-reference");
  assert.match(texts(search), /upload:upload-clip/);
  const metadata = data(
    await call(alice, "gallery", { action: "metadata", results: [found.result] }),
  );
  assert.equal(metadata.source_title, upload.source.title);
  assert.equal(metadata.display_title, upload.source.title);
  await failure(bob, "gallery", { action: "metadata", results: [found.result] });
  assert.deepEqual(
    f.requests.findLast(({ path }) => path === "/reference-assets/from-gallery").body,
    { galleryItemId: upload.id, frame: 0 },
  );
  for (const action of ["export", "delete"]) {
    await failure(bob, "gallery", { action, results: [found.result] });
    await failure(alice, "gallery", { action, results: [found.reference_asset_id] });
    await failure(alice, "gallery", { action, results: [found.result, "upload:missing"] });
  }
  assert.equal(
    f.requests.some(({ path }) => path === "/gallery/export" || path === "/gallery/delete"),
    false,
  );

  const uploadActions = [
    {
      action: "like",
      result: { liked: 1, results: [found.result] },
      body: { ids: [upload.url], rating: "liked" },
    },
    {
      action: "save_frame",
      frame_ms: 0,
      result: { reference_asset_id: "exported-frame" },
      body: { galleryItemId: upload.id, frame: 0 },
    },
    {
      action: "reverse",
      result: { job_id: "reversed-upload" },
      body: { galleryItemId: upload.id, kind: "reverse" },
    },
    {
      action: "show_original",
      result: { result: found.result, upscale_active: false },
      body: { galleryItemId: upload.id, active: false },
    },
  ];
  for (const { result, body, ...args } of uploadActions) {
    const selection = { ...args, results: [found.result] };
    const before = f.requests.length;
    await failure(bob, "gallery", selection);
    assert.equal(
      f.requests.slice(before).some(({ method }) => method === "POST"),
      false,
    );
    const answer = data(await call(alice, "gallery", selection));
    for (const [key, value] of Object.entries(result)) assert.deepEqual(answer[key], value);
    if (args.action === "save_frame") assert.equal(itemOf(f, answer.link), "frame-item");
    assert.deepEqual(f.requests.at(-1).body, body);
    assert.equal(f.requests.at(-1).account, upload.owner);
  }
  const upscale = { job_id: found.result, mode: "upscale", upscale_quality: "fast" };
  await failure(bob, "reuse", upscale);
  await failure(alice, "reuse", { ...upscale, output_index: 1 });
  const queued = data(await call(alice, "reuse", upscale));
  assert.equal(queued.job_id, "upscaled-upload");
  assert.deepEqual(f.requests.at(-1).body, { galleryItemId: upload.id, quality: "fast" });
  assert.equal(f.requests.at(-1).account, upload.owner);
  // The upload's link plays it without sign-in, in byte ranges, while it remains Alice's.
  assert.equal(itemOf(f, queued.link), upload.id);
  const part = await fetch(localLink(f, queued.link), { headers: { range: "bytes=0-3" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 0-3/${png.length}`);
  upload.owner = "bob-account";
  assert.equal((await fetch(localLink(f, queued.link))).status, 404);
  upload.owner = "alice-account";

  const id = jobId(await generate(alice, { prompts: ["A lighthouse"] }));
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=lighthouse.png" }],
  });
  const exported = data(
    await call(alice, "gallery", { action: "export", results: [found.result, id] }),
  );
  assert.equal(exported.count, 2);
  assert.equal(exported.link, "https://studio.example.test/api/gallery/export?selection=test");
  assert.deepEqual(f.requests.at(-1).body.ids, [`${id}-0`, upload.id]);
  assert.equal(f.requests.at(-1).account, upload.owner);

  const deleted = data(await call(alice, "gallery", { action: "delete", results: [found.result] }));
  assert.deepEqual(deleted, { deleted: 1, results: [found.result] });
  assert.deepEqual(f.requests.at(-1).body.ids, [upload.url]);
  assert.equal(f.requests.at(-1).account, upload.owner);
});

test("MCP previews an owned image's saved Edit or Recreate template without queuing work", async (t) => {
  const otherToken = "other-user-mcp-token-long-enough-for-the-fixture";
  const f = await fixture(t, {
    accountMode: true,
    enabled: false,
    authenticateAccountToken: (value) =>
      value === userToken
        ? plainAccount
        : value === otherToken
          ? { ...plainAccount, userId: "stable-other" }
          : null,
  });
  const id = crypto.randomUUID();
  f.jobs.set(id, {
    id,
    owner: `Bearer ${userToken}`,
    kind: "image",
    status: "done",
    outputs: [{ url: "/comfy/view?filename=window.png" }],
  });
  f.app.post("/api/suggestions", (req, res) =>
    res.json({
      suggestions: [
        {
          action: req.body.actions[0],
          prompt: "Side light on a leaded window.",
        },
      ],
    }),
  );
  const mine = await f.client("", userToken);
  const other = await f.client("", otherToken);
  const request = { action: "fix_prompt", results: [id], template_id: "relight" };
  const suggestions = () => f.requests.filter(({ path }) => path === "/suggestions");
  await failure(other, "gallery", request);
  await failure(mine, "gallery", { ...request, issue: "Too dim" });
  assert.deepEqual(suggestions(), []);

  for (const mode of ["edit", "recreate"]) {
    const proposed = data(await call(mine, "gallery", { ...request, mode }));
    assert.deepEqual(proposed, {
      result: "#1",
      template_id: "relight",
      preview: true,
      action: mode,
      prompt: "Side light on a leaded window.",
    });
    assert.deepEqual(suggestions().at(-1).body, {
      jobId: id,
      itemId: `${id}-0`,
      surface: "change",
      templateId: "relight",
      actions: [mode],
    });
    assert.equal(suggestions().at(-1).authorization, `Bearer ${userToken}`);
  }
  assert.equal(f.submitted.length, 0);
});

test("MCP resolves a finished browser job by UUID through the caller's Gallery", async (t) => {
  const otherToken = "other-user-mcp-token-long-enough-for-the-fixture";
  const otherAccount = { ...plainAccount, userId: "stable-other" };
  const f = await fixture(t, {
    accountMode: true,
    enabled: false,
    authenticateAccountToken: (value) =>
      value === userToken ? plainAccount : value === otherToken ? otherAccount : null,
  });
  const jobId = crypto.randomUUID();
  f.jobs.set(jobId, {
    id: jobId,
    owner: `Bearer ${userToken}`,
    kind: "image",
    status: "done",
    outputs: [{ url: "/comfy/view?filename=owned-browser-image.png" }],
  });
  const mine = await f.client("", userToken);
  const other = await f.client("", otherToken);
  await failure(other, "status", { job_id: jobId });
  assert.equal(ownership(f.dataDir).jobOwner(jobId), undefined);
  const status = data(await call(mine, "status", { job_id: jobId }));
  assert.equal(status.job_id, jobId);
  assert.equal(status.outputs.length, 1);
  assert.equal(status.ref, "#1");

  const unseenId = crypto.randomUUID();
  f.jobs.set(unseenId, { ...f.jobs.get(jobId), id: unseenId, gallery: [] });
  await failure(mine, "status", { job_id: unseenId });
  assert.equal(ownership(f.dataDir).jobOwner(unseenId), undefined);
});

test("MCP Queue pages in dispatch order and passes groups to the account-scoped Queue actions", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const jobs = Array.from({ length: 53 }, (_, index) => ({
    id: `job-${index}`,
    status: "queued",
    input: { kind: "image" },
    createdAt: "2026-11-04T00:00:00.000Z",
    ...(index >= 50 && { queueSet: "owned-set", queueBatch: "owned-prompt" }),
  }));
  const order = jobs.map(({ id }) => id).toReversed();
  f.queue({
    jobs,
    queueOrder: order,
    queuePositions: { "job-52": 1 },
    queueWorkers: { "job-52": "Radiance" },
    queueMoveGroups: { "job-52": "radiance:image" },
    pausedGroups: ["prompt:owned-prompt"],
    paused: { mine: false, all: false },
  });
  const request = async (args) => data(await call(client, "queue", args));
  const first = await request({ action: "list" });
  const second = await request({ action: "list", cursor: first.cursor });
  const final = await request({ action: "list", cursor: second.cursor });
  assert.deepEqual(
    [...first.jobs, ...second.jobs, ...final.jobs].map(({ job_id }) => job_id),
    order,
  );
  assert.equal(first.total, 53);
  assert.equal(final.cursor, undefined);
  assert.deepEqual(first.paused_groups, ["prompt:owned-prompt"]);
  const lead = first.jobs[0];
  assert.equal(lead.group_id, "set:owned-set");
  assert.equal(lead.prompt_group_id, "prompt:owned-prompt");
  assert.equal(lead.worker, "Radiance");
  assert.equal(lead.position, 1);
  assert.equal(lead.move_group, "radiance:image");
  await failure(client, "queue", { action: "list", cursor: "departed" });
  const changes = [];
  f.app.post("/api/queue/sets/:set/move", (req, res) => {
    changes.push([req.params.set, req.body]);
    return res.json({ ok: true });
  });
  f.app.post("/api/queue/groups/:group/cancel-waiting", (req, res) => {
    changes.push([req.params.group, req.body]);
    return res.json({
      outcomes: [
        { job: { status: "cancelled" } },
        { job: { status: "queued" }, error: "Unconfirmed" },
      ],
    });
  });
  await failure(client, "queue", { action: "move", group_id: lead.group_id, position: 0 });
  await request({
    action: "move",
    group_id: lead.group_id,
    beside: second.jobs[0].job_id,
    after: true,
  });
  assert.deepEqual(changes[0], ["owned-set", { beside: second.jobs[0].job_id, after: true }]);
  const cancelled = await request({ action: "cancel_waiting", group_id: lead.prompt_group_id });
  assert.deepEqual(changes[1], ["prompt:owned-prompt", {}]);
  assert.equal(cancelled.cancelled, 1);
  assert.match(cancelled.note, /could not confirm/);
});

test("Gallery, Queue, Dream, Taste and Reuse upscale act on the caller's own work through the UI's routes, never another account's", async (t) => {
  const otherToken = "other-user-mcp-token-long-enough-for-the-fixture";
  const otherAccount = { ...plainAccount, userId: "stable-other" };
  let preferences = {};
  const f = await fixture(t, {
    accountMode: true,
    enabled: false,
    accountPreferences: (owner) => (owner === plainAccount.userId ? preferences : {}),
    authenticateAccountToken: (value) =>
      value === userToken ? plainAccount : value === otherToken ? otherAccount : null,
  });
  const seen = [];
  const record = (name, reply) => (req, res) => {
    seen.push({
      name,
      method: req.method,
      path: req.path,
      body: req.body,
      authorization: req.headers.authorization,
    });
    res.json(typeof reply === "function" ? reply(req) : reply);
  };
  let removedCount;
  f.app.post("/api/gallery/favorite", record("favorite", { ok: true, items: [] }));
  f.app.post(
    "/api/gallery/delete",
    record("delete", (req) => ({ ok: true, removed: req.body.ids.slice(0, removedCount) })),
  );
  f.app.post("/api/gallery/errors/clear", record("clear", { ok: true, cleared: 2 }));
  f.app.post(
    "/api/gallery/export",
    record("export", { href: "/api/gallery/export?selection=test" }),
  );
  f.app.post(
    "/api/gallery/frame",
    record("frame", { asset: { id: "frame-asset" }, itemId: "frame-item" }),
  );
  f.app.post("/api/gallery/video-edit", record("edit", { jobId: "edited-video" }));
  f.app.post("/api/gallery/library-review/:id", record("review", { ok: true }));
  f.app.post("/api/gallery/items/:id/viewed", record("viewed", { ok: true }));
  f.app.post("/api/result-sets/more", record("more", { jobIds: ["related-result"] }));
  f.app.post(
    "/api/suggestions/inspect",
    record("inspect", { status: "issue", issue: "The lantern handle is broken." }),
  );
  const resultMenus = {
    viewer: [{ label: "Warmer Light", request: "Warm the light." }],
    edit: [{ label: "Brass Handle", request: "Change the handle to brass." }],
    recreate: [{ label: "Wider View", request: "Show more of the pier." }],
    animate: [{ label: "Flicker", request: "The flame flickers." }],
  };
  f.app.post(
    "/api/suggestions",
    record("suggestions", (req) =>
      req.body.savedOnly
        ? req.body.itemId.endsWith("-1")
          ? { suggestions: resultMenus.viewer, resultMenus }
          : { suggestions: [] }
        : {
            suggestions: [
              { action: "recreate", prompt: "A lantern with a continuous brass handle." },
            ],
          },
    ),
  );
  const setContext = { scene: { name: "Harbour Steps" }, notes: "Keep the tide in view." };
  const contextualFields = {
    title: "Brass Lantern",
    caption: { text: "A brass lantern on a stone step.", tags: ["lantern", "stone"] },
    resultSet: {
      id: "set-a",
      title: "Study",
      variation: "Lantern at the Tide Line",
      caption: "A lantern study.",
      context: setContext,
    },
  };
  f.app.patch(
    "/api/gallery/items/:id/metadata",
    record("metadata", (req) => ({
      item: {
        ...contextualFields,
        number: 17,
        resultMetadata: { title: req.body.title, notes: "Earlier notes." },
      },
    })),
  );
  let sourceAvailable = true;
  f.app.get("/api/gallery/items/:id", (req, res) => {
    if (req.params.id === `${id}-0` && !sourceAvailable) return res.sendStatus(404);
    return record("metadata", {
      item:
        req.params.id === `${id}-1`
          ? {
              ...contextualFields,
              id: `${id}-1`,
              number: 17,
              parentItemId: `${id}-0`,
              resultMetadata: { notes: "Earlier notes." },
            }
          : req.params.id === `${id}-0`
            ? {
                id: `${id}-0`,
                jobId: id,
                index: 0,
                number: 1,
                title: "First Study",
                resultSet: { source: "compare", variation: "Seed 42" },
              }
            : { number: 17, resultMetadata: { notes: "Earlier notes." } },
    })(req, res);
  });
  f.app.post("/api/upscale", record("upscale", { ok: true, jobId: "upscale-1", plan: {} }));
  f.app.post(
    "/api/upscale/toggle",
    record("upscale display", (req) => ({ ok: true, upscaleActive: req.body.active })),
  );
  const mine = await f.client("", userToken);
  const other = await f.client("", otherToken);
  const id = jobId(await generate(mine));
  Object.assign(f.jobs.get(id), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=a.png" }, { url: "/comfy/view?filename=b.png" }],
  });

  // Gallery: like one output, dislike it, delete both, clear failed items; each with the caller's own credential.
  assert.deepEqual(
    data(await call(mine, "gallery", { action: "like", results: [id], output_index: 1 })),
    { liked: 1, results: ["#2"] },
  );
  assert.deepEqual(seen.at(-1).body, { ids: ["/comfy/view?filename=b.png"], rating: "liked" });
  const { outputs } = data(await call(mine, "status", { job_id: id }));
  assert.equal(
    data(await call(mine, "gallery", { action: "dislike", results: [outputs[1].url] })).disliked,
    1,
  );
  assert.deepEqual(seen.at(-1).body, { ids: ["/comfy/view?filename=b.png"], rating: "disliked" });
  assert.equal(seen.at(-1).authorization, `Bearer ${userToken}`);
  const beforeReport = f.submitted.length;
  const beforeDeniedInspection = seen.length;
  await failure(mine, "gallery", { action: "inspect", results: [id] });
  await failure(other, "gallery", { action: "inspect", results: [id], output_index: 1 });
  await failure(other, "gallery", { action: "fix_prompt", results: [id], issue: "Broken handle" });
  await failure(other, "gallery", { action: "suggestions", results: [id], output_index: 1 });
  await failure(mine, "gallery", { action: "suggestions", results: [id] });
  assert.equal(seen.length, beforeDeniedInspection);
  const results = ["#1b"];
  assert.deepEqual(data(await call(mine, "gallery", { action: "suggestions", results })), {
    result: "#2",
    menus: resultMenus,
  });
  assert.deepEqual(seen.at(-1).body, {
    jobId: id,
    itemId: `${id}-1`,
    surface: "viewer",
    savedOnly: true,
    includeMenus: true,
  });
  assert.equal(seen.at(-1).authorization, `Bearer ${userToken}`);
  assert.deepEqual(data(await call(mine, "gallery", { action: "suggestions", results: ["#1a"] })), {
    result: "#1",
    menus: { viewer: [] },
  });
  const found = data(await call(mine, "gallery", { action: "inspect", results }));
  assert.deepEqual(found, {
    status: "issue",
    issue: "The lantern handle is broken.",
    result: "#2",
  });
  assert.deepEqual(seen.at(-1).body, { jobId: id, itemId: `${id}-1` });
  assert.equal(seen.at(-1).authorization, `Bearer ${userToken}`);
  assert.deepEqual(
    data(await call(mine, "gallery", { action: "fix_prompt", results, issue: found.issue })),
    { prompt: "A lantern with a continuous brass handle.", result: "#2" },
  );
  assert.deepEqual(seen.at(-1).body, {
    jobId: id,
    itemId: `${id}-1`,
    surface: "change",
    request:
      "Rewrite the prompt to fix this issue, keeping everything else: The lantern handle is broken.",
    actions: ["recreate"],
  });
  assert.equal(f.submitted.length, beforeReport);
  await call(mine, "gallery", { action: "dislike", results, issue: found.issue });
  assert.deepEqual(seen.at(-1).body, {
    ids: ["/comfy/view?filename=b.png"],
    rating: "disliked",
    issue: found.issue,
  });
  await failure(mine, "gallery", { action: "metadata", results: [id], title: "One title" });
  const metadata = {
    number: 17,
    title: "",
    display_title: "Lantern at the Tide Line",
    notes: "Earlier notes.",
    generated_title: "Brass Lantern",
    caption: "A brass lantern on a stone step.",
    tags: ["lantern", "stone"],
    set: { id: "set-a", title: "Study", caption: "A lantern study." },
    context: setContext,
  };
  assert.deepEqual(
    data(await call(mine, "gallery", { action: "metadata", results: ["#1b"] })),
    metadata,
  );
  assert.deepEqual(
    data(await call(mine, "gallery", { action: "metadata", results: ["#1b"], title: "New Study" })),
    { ...metadata, title: "New Study", display_title: "New Study" },
  );
  assert.equal(decodeURIComponent(seen.at(-1).path), `/api/gallery/items/${id}-1/metadata`);
  assert.deepEqual(seen.at(-1).body, { title: "New Study" });
  const lineage = data(await call(mine, "gallery", { action: "lineage", results }));
  assert.equal(lineage.result, "#2");
  assert.equal(lineage.relationship, "version");
  assert.deepEqual(lineage.set, { id: "set-a", title: "Study" });
  assert.equal(lineage.source.ref, "#1");
  assert.equal(lineage.source.title, "First Study");
  assert.match(lineage.source.link, /^https:\/\/studio\.example\.test\/mcp\/results\//);
  assert.equal(seen.at(-1).authorization, `Bearer ${userToken}`);
  sourceAvailable = false;
  assert.equal(
    data(await call(mine, "gallery", { action: "lineage", results })).source_unavailable,
    true,
  );
  assert.equal(
    data(await call(mine, "gallery", { action: "delete", results: ["#1"], output_index: 1 }))
      .deleted,
    1,
  );
  assert.deepEqual(seen.at(-1).body, { ids: ["/comfy/view?filename=a.png"] });
  // A pick such as "1b" names one output by its letter, beside another ref's.
  assert.deepEqual(
    data(await call(mine, "gallery", { action: "like", results: ["#1b", "result 1 a"] })),
    { liked: 2, results: ["#1", "#2"] },
  );
  assert.deepEqual(seen.at(-1).body, {
    ids: ["/comfy/view?filename=a.png", "/comfy/view?filename=b.png"],
    rating: "liked",
  });
  const beforeMissing = seen.length;
  for (const action of ["delete", "like", "export"]) {
    const rejected = await call(mine, "gallery", { action, results: ["#1", "#1c"] });
    assert.equal(rejected.isError, true);
    assert.match(texts(rejected), /#1c/);
  }
  assert.equal(seen.length, beforeMissing);
  removedCount = 1;
  assert.deepEqual(data(await call(mine, "gallery", { action: "delete", results: [id] })), {
    deleted: 1,
    results: ["#1"],
  });
  removedCount = undefined;
  assert.equal(data(await call(mine, "gallery", { action: "delete", results: [id] })).deleted, 2);
  assert.deepEqual(data(await call(mine, "gallery", { action: "clear_failed" })), { cleared: 2 });
  const exported = data(await call(mine, "gallery", { action: "export", results: ["#1b"] }));
  assert.equal(exported.link, "https://studio.example.test/api/gallery/export?selection=test");
  assert.deepEqual(seen.at(-1).body, { ids: [`${id}-1`] });
  for (const action of ["review", "unreview"]) {
    await call(mine, "gallery", { action, results: ["#1b"] });
    assert.equal(seen.at(-1).path, `/api/gallery/library-review/${id}-1`);
    assert.deepEqual(seen.at(-1).body, { reviewed: action === "review" });
  }
  const viewed = data(await call(mine, "gallery", { action: "mark_viewed", results: ["#1b"] }));
  assert.equal(viewed.viewed, true);
  assert.equal(seen.at(-1).path, `/api/gallery/items/${id}-1/viewed`);
  for (const scope of ["image", "set"]) {
    const more = data(await call(mine, "gallery", { action: `more_${scope}`, results: ["#1b"] }));
    assert.equal(more.jobs[0].job_id, "related-result");
    assert.deepEqual(seen.at(-1).body, { itemId: `${id}-1`, scope });
  }
  const clip = jobId(await generate(mine, { kind: "video", profile_id: videoProfile.id }));
  Object.assign(f.jobs.get(clip), {
    status: "done",
    outputs: [{ url: "/comfy/view?filename=loop.mp4" }],
  });
  await failure(mine, "gallery", { action: "inspect", results: [clip] });
  await failure(mine, "gallery", { action: "save_frame", results: ["#1"] });
  await failure(other, "gallery", { action: "save_frame", results: [clip] });
  await failure(other, "reuse", { job_id: clip, mode: "reference" });
  await failure(mine, "reuse", { job_id: clip, mode: "extend", frame_ms: 0 });
  await failure(mine, "reuse", { job_id: id, mode: "reference", frame_ms: 0 });
  for (const [frame_ms, expected] of [
    [0, 0],
    [undefined, "last"],
  ]) {
    const { asset } = data(
      await call(mine, "reuse", { job_id: clip, mode: "reference", frame_ms }),
    );
    assert.equal(asset.id, `fixture-frame-${clip}-0-${expected}`);
    const submitted = f.submitted.length;
    await generate(mine, { preview: true, reference_asset_ids: [asset.id] });
    assert.equal(f.submitted.length, submitted);
  }
  const frame = data(
    await call(mine, "gallery", { action: "save_frame", results: [clip], frame_ms: 0 }),
  );
  assert.equal(frame.reference_asset_id, "frame-asset");
  assert.equal(itemOf(f, frame.link), "frame-item");
  assert.deepEqual(seen.at(-1).body, { galleryItemId: `${clip}-0`, frame: 0 });
  await call(mine, "gallery", { action: "save_frame", results: [clip] });
  assert.deepEqual(seen.at(-1).body, { galleryItemId: `${clip}-0`, frame: "last" });
  const edit = { action: "reverse" };
  await failure(mine, "gallery", { ...edit, results: [id] });
  await failure(other, "gallery", { ...edit, results: [clip] });
  const edited = data(await call(mine, "gallery", { ...edit, results: [clip] }));
  assert.equal(edited.job_id, "edited-video");
  assert.match(edited.link, /^https:\/\/studio\.example\.test\/mcp\/results\//);
  assert.deepEqual(seen.at(-1).body, { galleryItemId: `${clip}-0`, kind: "reverse" });
  // Reuse upscale enlarges a finished output by its gallery item.
  const upscaled = data(
    await call(mine, "reuse", { job_id: id, mode: "upscale", upscale_quality: "high" }),
  );
  assert.equal(upscaled.upscaling, true);
  assert.deepEqual(seen.at(-1).body, { galleryItemId: `${id}-0`, quality: "high" });
  const exactUpscale = await call(mine, "reuse", {
    job_id: "#1b",
    mode: "upscale",
    upscale_engine: "seedvr2",
    upscale_target: 4096,
    face_detail: true,
  });
  const queuedUpscale = data(exactUpscale);
  assert.equal(queuedUpscale.upscaling, true);
  assert.equal(queuedUpscale.job_id, "upscale-1");
  assert.equal(queuedUpscale.link, outputs[1].link);
  assert.deepEqual(seen.at(-1).body, {
    galleryItemId: `${id}-1`,
    quality: "balanced",
    engine: "seedvr2",
    target: 4096,
    faceDetail: true,
  });
  assert.equal(seen.at(-1).authorization, `Bearer ${userToken}`);
  await call(mine, "reuse", {
    job_id: clip,
    mode: "upscale",
    upscale_engine: "flashvsr-plus",
    upscale_target: 0,
    face_detail: false,
  });
  assert.deepEqual(seen.at(-1).body, {
    galleryItemId: `${clip}-0`,
    quality: "balanced",
    engine: "flashvsr-plus",
    target: 0,
    faceDetail: false,
  });
  // The account's own Upscale menu choices fill what a call leaves out.
  preferences = {
    actionSettings: {
      "upscale-engine-image": "seedvr2",
      "upscale-face-detail": true,
      "upscale-quality": "high",
      "upscale-size": 2048,
    },
  };
  await call(mine, "reuse", { job_id: id, mode: "upscale", upscale_quality: "fast" });
  assert.deepEqual(seen.at(-1).body, {
    galleryItemId: `${id}-0`,
    quality: "fast",
    engine: "seedvr2",
    target: 2048,
    faceDetail: true,
  });
  preferences = {};
  const upscaleJob = { id: queuedUpscale.job_id, status: "queued" };
  f.jobs.set(upscaleJob.id, upscaleJob);
  await failure(other, "cancel", { job_id: upscaleJob.id });
  assert.equal(upscaleJob.status, "queued");
  assert.equal(data(await call(mine, "cancel", { job_id: upscaleJob.id })).ok, true);
  assert.equal(upscaleJob.status, "cancelled");
  assert.equal(f.jobs.get(id).status, "done");

  const beforeInvalidUpscale = seen.length;
  await failure(mine, "reuse", { job_id: id, mode: "again", upscale_quality: "high" });
  await failure(mine, "reuse", { job_id: id, mode: "again", upscale_target: 0 });
  await failure(mine, "reuse", { job_id: id, mode: "upscale", upscale_target: 1024 });
  await failure(mine, "reuse", { job_id: clip, mode: "upscale", face_detail: true });
  assert.equal(seen.length, beforeInvalidUpscale);
  await failure(mine, "gallery", { action: "show_upscale", results: [id] });
  for (const [action, active] of [
    ["show_upscale", true],
    ["show_original", false],
  ]) {
    const args = { action, results: ["#1b"] };
    assert.deepEqual(data(await call(mine, "gallery", args)), {
      result: "#2",
      upscale_active: active,
    });
    assert.deepEqual(seen.at(-1).body, { galleryItemId: `${id}-1`, active });
    assert.equal(seen.at(-1).authorization, `Bearer ${userToken}`);
  }

  // Another account can't name these results, so nothing reaches the studio.
  const before = seen.length;
  for (const [name, args] of [
    ["gallery", { action: "delete", results: [id] }],
    ["gallery", { action: "like", results: [id] }],
    ["gallery", { action: "metadata", results: [id], title: "Other title" }],
    ["gallery", { action: "lineage", results: [id], output_index: 1 }],
    ["gallery", { action: "show_upscale", results: [id], output_index: 1 }],
    ["queue", { action: "retry", job_id: id }],
    ["reuse", { job_id: id, mode: "upscale" }],
  ])
    await failure(other, name, args);
  assert.equal(seen.length, before);

  // Queue: list unfinished and failed work with refs, then act on one job or the whole queue.
  f.queue({
    jobs: [
      {
        id,
        status: "failed",
        reason: "Out of memory",
        input: { kind: "image", prompt: "A landscape" },
        createdAt: "2026-11-04T00:00:00.000Z",
      },
      {
        id: "composer-job",
        status: "queued",
        operation: "image",
        input: { kind: "image", prompt: "From the composer" },
        createdAt: "2026-11-04T00:01:00.000Z",
      },
      {
        id: "pending-upscale",
        status: "queued",
        operation: "upscale",
        input: { kind: "image" },
        createdAt: "2026-11-04T00:02:00.000Z",
      },
      { id: "finished-job", status: "completed", input: {}, createdAt: "" },
    ],
    paused: { mine: true, all: false },
  });
  f.app.post(
    "/api/queue/:action",
    record("queue", (req) =>
      req.params.action === "cancel-all"
        ? { outcomes: [{ job: { id: "composer-job" }, cancelRequested: true }] }
        : { ok: true },
    ),
  );
  f.app.post(
    "/api/queue/:id/:action",
    record("queue-job", (req) =>
      req.params.action === "retry"
        ? { job: { id: "retried-job", status: "queued" } }
        : { ok: true },
    ),
  );
  const listed = data(await call(mine, "queue", { action: "list" }));
  assert.equal(listed.paused, true);
  assert.deepEqual(
    listed.jobs.map((job) => [job.ref, job.job_id, job.status]),
    [
      // Studio numbers a job from the composer once it shows; until then its id names it.
      [undefined, "composer-job", "queued"],
      [undefined, "pending-upscale", "queued"],
      ["#1", id, "failed"],
    ],
  );
  assert.equal(listed.jobs[0].operation, "image");
  assert.equal(listed.jobs[1].operation, "upscale");
  await call(mine, "queue", { action: "move", job_id: "composer-job", position: 0 });
  assert.deepEqual(
    [seen.at(-1).path, seen.at(-1).body],
    ["/api/queue/composer-job/move", { to: 0 }],
  );
  const retried = data(await call(mine, "queue", { action: "retry", job_id: id }));
  assert.equal(retried.job_id, "retried-job");
  assert.equal(retried.ref, undefined);
  await call(mine, "queue", { action: "pause" });
  assert.equal(seen.at(-1).path, "/api/queue/pause");
  assert.deepEqual(data(await call(mine, "queue", { action: "cancel_all", scope: "account" })), {
    scope: "account",
    cancelled: 1,
  });
  await failure(mine, "queue", { action: "move", job_id: "composer-job" });
  // Another account's list never adopts a job this account already holds.
  await call(other, "queue", { action: "list" });
  await failure(other, "queue", { action: "clear", job_id: "composer-job" });

  // Dream follows the account's group: the route's refusal reaches the chat.
  f.app.get("/api/dream", (req, res) =>
    req.headers.authorization === `Bearer ${otherToken}`
      ? res.status(403).json({ ok: false, error: "Dream is off for this account." })
      : res.json({
          status: "waiting",
          settings: { enabled: true },
          today: { images: 1 },
          unseen: [
            {
              id: "dream-item",
              jobId: "dream-job",
              index: 0,
              number: 4,
              type: "image",
              prompt: "A dreamy lake",
              dream: { state: "unseen" },
            },
            {
              id: "pair-item",
              jobId: "pair-job",
              index: 0,
              number: 5,
              type: "image",
              prompt: "Warm light",
              dream: { state: "unseen", pair: { id: "pair-1", side: 0, label: "Warm" } },
            },
            ...Array.from({ length: 22 }, (_, i) => ({
              id: `filler-${i}`,
              type: "image",
              dream: { state: "unseen" },
            })),
            ...[0, 1].map((index) => ({
              id: `series-${index}`,
              type: "image",
              dream: { state: "unseen" },
              resultSet: { id: "series-1", source: "dream", index },
            })),
          ],
        }),
  );
  f.app.put(
    "/api/dream/settings",
    record("dream-settings", (req) => ({ settings: req.body })),
  );
  f.app.post(
    "/api/dream/pairs/:pair/answer",
    record("dream-answer", { items: [{ id: "pair-item", dream: { state: "kept" } }] }),
  );
  f.app.post("/api/dream/pass", record("dream-pass", { ok: true }));
  f.app.post("/api/dream/undo", record("dream-undo", { ok: true }));
  f.app.post("/api/dream/sets/:set/answer", record("dream-set", { ok: true }));
  f.app.post(
    "/api/dream/:item/:verdict",
    record("dream-verdict", (req) =>
      req.params.verdict === "variations" ? { item: {}, jobId: "variation-job" } : { item: {} },
    ),
  );
  const dream = data(await call(mine, "dream", { action: "status" }));
  assert.deepEqual(
    dream.items.slice(0, 2).map((item) => [item.item_id, item.ref, item.pair_id]),
    [
      ["dream-item", "#4", undefined],
      ["pair-item", "#5", "pair-1"],
    ],
  );
  assert.deepEqual(
    dream.items.slice(-2).map((item) => [item.item_id, item.set_id, item.set_index]),
    [
      ["series-0", "series-1", 0],
      ["series-1", "series-1", 1],
    ],
  );
  assert.match(dream.items[0].link, /^https:\/\/studio\.example\.test\/mcp\/results\//);
  assert.match(
    texts(await call(other, "dream", { action: "status" })),
    /Dream is off for this account/,
  );
  await call(mine, "dream", { action: "keep", item_id: "dream-item" });
  assert.equal(seen.at(-1).path, "/api/dream/dream-item/keep");
  assert.deepEqual(
    data(
      await call(mine, "dream", { action: "answer", pair_id: "pair-1", answer: "a", like: true }),
    ),
    { kept: ["pair-item"] },
  );
  assert.deepEqual(seen.at(-1).body, { answer: "a", like: true });
  await call(mine, "dream", {
    action: "answer",
    pair_id: "pair-1",
    answer: "ac",
    like: true,
  });
  assert.deepEqual(seen.at(-1).body, { answer: "ac", like: true });
  assert.deepEqual(
    data(await call(mine, "dream", { action: "super_like", item_id: "dream-item" })),
    { item_id: "dream-item", super_like: true },
  );
  assert.equal(seen.at(-1).path, "/api/dream/dream-item/super-like");
  await call(mine, "dream", { action: "pass", item_ids: ["pair-item"], reason: "similar" });
  assert.deepEqual(seen.at(-1).body, { ids: ["pair-item"], reason: "similar" });
  const item_ids = ["series-0", "series-1"];
  await call(mine, "dream", {
    action: "answer_set",
    set_id: "series-1",
    item_ids,
    verdict: "like",
    liked_item_id: "series-1",
    overrides: { "series-0": "discard" },
  });
  assert.deepEqual(seen.at(-1).body, {
    ids: item_ids,
    verdict: "like",
    likedId: "series-1",
    overrides: { "series-0": "discard" },
  });
  await call(mine, "dream", { action: "undo", set_id: "series-1", item_ids });
  assert.deepEqual(seen.at(-1).body, { ids: item_ids, setId: "series-1" });
  const varied = data(
    await call(mine, "dream", { action: "variations", item_id: "dream-item", count: 2 }),
  );
  assert.equal(varied.job_id, "variation-job");
  assert.deepEqual(seen.at(-1).body, { count: 2 });
  await call(mine, "dream", { action: "settings", settings: { paused: true, dailyImages: 5 } });
  assert.deepEqual(seen.at(-1).body, { paused: true, dailyImages: 5 });

  // Taste: the profile and a LoRA's rating.
  f.app.get("/api/taste", (_req, res) =>
    res.json({
      learnt: { likes: ["fog"] },
      preferences: { prefer: "Moody light", exclusions: ["clowns"] },
      signals: 3,
    }),
  );
  f.app.post(
    "/api/loras/library/ops",
    record("lora-ops", { library: { ratings: { "fixture-effect.safetensors": "liked" } } }),
  );
  assert.deepEqual(data(await call(mine, "taste")), { exclusions: ["clowns"] });
  f.app.post(
    "/api/taste/reset",
    record("taste-reset", { preferences: { exclusions: ["clowns"] } }),
  );
  assert.deepEqual(data(await call(mine, "taste", { action: "reset" })), {
    exclusions: ["clowns"],
  });
  assert.equal(seen.at(-1).name, "taste-reset");
  f.app.put(
    "/api/taste",
    record("taste-edit", (req) => ({ preferences: req.body.preferences })),
  );
  assert.deepEqual(
    data(
      await call(mine, "taste", {
        action: "edit",
        preferences: { exclusions: ["clowns", "mimes"], prefer: null },
      }),
    ),
    { preferences: { exclusions: ["clowns", "mimes"], prefer: null } },
  );
  assert.equal(seen.at(-1).authorization, `Bearer ${userToken}`);
  await failure(mine, "taste", { action: "read", preferences: { prefer: "Fog" } });
  // Preferences: the account's own, as Settings › Preferences reads and saves them; the app's own
  // screens' preferences stay out of the chat.
  const foxes = {
    id: "view-1",
    name: "Liked Foxes",
    search: "fox",
    sort: "oldest",
    filters: { model: ["image:a", "image:b"], rating: "liked", uploads: false },
  };
  const saved = {
    preferences: {
      loras: true,
      uncensoredModels: true,
      appearance: { scheme: "dark" },
      galleryViews: [foxes],
    },
    grants: { loras: true, uncensoredModels: false },
  };
  f.app.get("/api/preferences", record("preferences", saved));
  f.app.patch(
    "/api/preferences",
    record("preferences-save", (req) => ({
      ...saved,
      preferences: { ...saved.preferences, ...req.body },
    })),
  );
  f.app.get("/api/prompts", record("prompts", { enabled: true, prompts: [] }));
  f.app.post(
    "/api/prompts/enabled",
    record("prompts-enabled", (req) => ({ ok: true, enabled: req.body.enabled, prompts: [] })),
  );
  assert.deepEqual(data(await call(mine, "preferences", {})), {
    preferences: { loras: true, uncensoredModels: true, keepRecentPrompts: true },
    galleryViews: [{ name: "Liked Foxes", search: "fox", sort: "oldest" }],
    grants: { loras: true, uncensoredModels: false },
  });
  const forgetting = data(
    await call(mine, "preferences", { changes: { keepRecentPrompts: false } }),
  );
  assert.equal(forgetting.preferences.keepRecentPrompts, false);
  assert.deepEqual(
    seen.filter(({ name }) => name === "prompts-enabled").map(({ body }) => body),
    [{ enabled: false }],
  );
  await failure(mine, "preferences", { changes: { galleryViews: [] } });
  // Search takes a saved view by name, with its search, sort and filters.
  await call(mine, "search", { view: "liked foxes" });
  const listing = f.requests.findLast((request) => request.path === "/gallery");
  assert.deepEqual(
    [listing.query.q, listing.query.sort, listing.query.model, listing.query.rating],
    ["fox", "oldest", ["image:a", "image:b"], "liked"],
  );
  await failure(mine, "search", { view: "Nothing Saved" });
  assert.equal(
    data(await call(mine, "preferences", { changes: { loras: false } })).preferences.loras,
    false,
  );
  assert.deepEqual(seen.at(-1).body, { loras: false });
  assert.equal(seen.at(-1).authorization, `Bearer ${userToken}`);
  await failure(mine, "preferences", { changes: { appearance: { scheme: "light" } } });
  assert.deepEqual(
    data(
      await call(mine, "taste", {
        action: "rate_lora",
        lora: "fixture-effect.safetensors",
        rating: "like",
      }),
    ),
    { lora: "fixture-effect.safetensors", rating: "liked" },
  );
  assert.deepEqual(seen.at(-1).body, {
    ops: [{ op: "rating", name: "fixture-effect.safetensors", rating: "liked" }],
  });

  // Chat context: generate's series and notes, and a standing note, are kept for Dream.
  f.app.post(
    "/api/dream/notes",
    record("notes", (req) => ({ notes: [{ id: "note-1", text: req.body.text }] })),
  );
  f.app.get("/api/dream/notes", record("notes", { notes: [{ id: "note-1", text: "Note." }] }));
  f.app.delete("/api/dream/notes/note-1", record("notes", { notes: [] }));
  const noted = jobId(
    await generate(mine, {
      context: { series: "Noir", notes: "She's a barista into 90s grunge." },
    }),
  );
  for (let wait = 0; wait < 100 && !seen.some((entry) => entry.name === "notes"); wait++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(seen.at(-1).body, {
    text: "Noir: She's a barista into 90s grunge.",
    chat: "",
    results: [noted],
  });
  assert.deepEqual(
    data(await call(mine, "taste", { action: "note", note: "We're making a moody noir series." })),
    { saved: "We're making a moody noir series.", notes: 1 },
  );
  assert.deepEqual(seen.at(-1).body, { text: "We're making a moody noir series.", chat: "" });
  assert.deepEqual(
    data(await call(mine, "taste", { action: "note", note: "Linked note.", results: [id] })),
    { saved: "Linked note.", notes: 1 },
  );
  assert.deepEqual(seen.at(-1).body, { text: "Linked note.", chat: "", results: [id] });
  assert.deepEqual(data(await call(mine, "taste", { action: "list_notes" })), {
    notes: [{ id: "note-1", text: "Note." }],
  });
  assert.deepEqual(data(await call(mine, "taste", { action: "delete_note", note_id: "note-1" })), {
    notes: 0,
  });
  assert.ok(seen.every((entry) => entry.authorization.startsWith("Bearer ")));
});

test("Dream Inbox uses the owner's credential to list, edit, dismiss and undo proposals", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    enabled: false,
    authenticateAccountToken: (value) =>
      value === userToken ? plainAccount : value === adminToken ? adminAccount : null,
  });
  const proposal = {
    id: "brief-1",
    kind: "brief",
    title: "Vary the Viewpoint",
    why: "Recent shots use the same camera angle.",
    projectId: "orchard",
    change: { brief: { description: "See the orchard from several angles." } },
    evidence: [{ id: "evidence-1", jobId: "orchard-job", type: "image", number: 7 }],
  };
  const inbox = { proposals: [proposal], savedCards: [{ id: "saved-1", title: "The Orchard" }] };
  const needsOwner = (req, res, next) =>
    req.headers.authorization === `Bearer ${userToken}`
      ? next()
      : res.status(403).json({ error: "Dream is off for this account." });
  f.app.get("/api/dream/inbox", needsOwner, (_req, res) => res.json(inbox));
  f.app.post("/api/dream/inbox/clear", needsOwner, (_req, res) => res.json({ proposals: [] }));
  f.app.post("/api/dream/inbox/:id/:action", needsOwner, (req, res) =>
    res.json(
      req.params.action === "undo"
        ? inbox
        : {
            proposals: [],
            ...(req.params.action === "accept" ? { accepted: { id: req.params.id } } : {}),
          },
    ),
  );
  const mine = await f.client("", userToken);
  const other = await f.client("", adminToken);
  const listed = data(await call(mine, "dream", { action: "inbox" }));
  assert.deepEqual(listed.proposals[0].change, proposal.change);
  assert.equal(listed.proposals[0].project_id, proposal.projectId);
  assert.equal(listed.proposals[0].evidence[0].ref, "#7");
  assert.equal(listed.saved_cards[0].id, "saved-1");
  const change = { brief: { description: "Show the orchard from the hill." } };
  const apply = { action: "accept_proposal", proposal_id: proposal.id, change };
  assert.match(texts(await call(other, "dream", apply)), /Dream is off for this account/);
  assert.equal(f.requests.at(-1).authorization, `Bearer ${adminToken}`);
  assert.deepEqual(data(await call(mine, "dream", apply)).accepted, { id: proposal.id });
  assert.deepEqual(f.requests.at(-1).body, { change });
  const reason = "Keep the established camera for now.";
  await call(mine, "dream", { action: "dismiss_proposal", proposal_id: proposal.id, reason });
  assert.equal(f.requests.at(-1).path, "/dream/inbox/brief-1/dismiss");
  assert.deepEqual(f.requests.at(-1).body, { reason });
  const undone = data(
    await call(mine, "dream", { action: "undo_proposal", proposal_id: proposal.id }),
  );
  assert.equal(undone.proposals[0].id, proposal.id);
  assert.deepEqual(data(await call(mine, "dream", { action: "clear_inbox", reason })), {
    proposals: [],
  });
  assert.equal(f.requests.at(-1).path, "/dream/inbox/clear");
});

test("admin tools chain a Library search, a one-call install and a named update check, and Maintenance stays with administrators", async (t) => {
  const f = await fixture(t, {
    accountMode: true,
    enabled: false,
    authenticateAccountToken: (value) =>
      value === adminToken ? adminAccount : value === userToken ? plainAccount : null,
  });
  const seen = [];
  const record = (reply) => (req, res) => {
    seen.push({ method: req.method, path: req.path, body: req.body });
    res.json(typeof reply === "function" ? reply(req) : reply);
  };
  const imported = {
    id: "imp-glow",
    input: { kind: "civitai-model", url: "https://civitai.com/models/1?modelVersionId=2" },
    state: "needs-files",
    grade: { value: "exact", reasons: [] },
    resources: [
      { role: "lora", want: { file: "glow.safetensors", folder: "loras" }, status: "missing" },
    ],
  };
  f.app.post("/api/library/lookup", record({ ok: true, lookup: { query: "glow", results: [] } }));
  f.app.post(
    "/api/library/imports/:id/download",
    record({ ok: true, import: { ...imported, state: "downloading" }, queued: 1 }),
  );
  f.app.delete("/api/library/imports/:id", record({ ok: true }));
  f.app.post(
    "/api/gallery/import/link",
    record((req) =>
      req.body.url.includes("reddit")
        ? { ok: true, title: "A post", imported: 2, failed: [] }
        : { ok: true, import: imported },
    ),
  );
  f.app.get("/api/library/items", (_req, res) =>
    res.json({
      ok: true,
      items: [
        { key: "loras/glow.safetensors", title: "Glow", kind: "lora", origin: "civitai" },
        { key: "loras/other.safetensors", title: "Other", kind: "lora", origin: "civitai" },
      ],
    }),
  );
  f.app.post(
    "/api/library/updates/check",
    record({
      ok: true,
      checkedAt: "2026-11-04T00:00:00.000Z",
      available: 0,
      byEntry: {
        "loras/glow.safetensors": { state: "current" },
        "loras/other.safetensors": { state: "available" },
      },
    }),
  );
  f.app.post(
    "/api/maintenance/migrations",
    record((req) => ({ ok: true, apply: req.body.apply, steps: {} })),
  );
  f.app.get("/api/maintenance/unfinished", (_req, res) =>
    res.json({
      jobs: [
        {
          id: "stuck",
          ownerId: "stable-user",
          status: "running",
          input: { kind: "video" },
          createdAt: "",
        },
      ],
    }),
  );
  f.app.post(
    "/api/maintenance/unfinished/:action",
    record({ job: { id: "stuck", status: "cancelled" } }),
  );
  f.app.post("/api/queue/pause-all", record({ ok: true }));
  f.app.get("/api/profiles/duplicates", (_req, res) =>
    res.json({ ok: true, hash: "dup-hash", merges: [] }),
  );
  f.app.post("/api/profiles/duplicates/merge", record({ ok: true, merged: [] }));
  const admin = await f.client("", adminToken);

  // Search Civitai for a LoRA by base model, install a found version in one call, check it by name.
  await call(admin, "lookup", { query: "glow", type: "lora", base_model: "Flux.1 D" });
  assert.deepEqual(seen.at(-1).body, { query: "glow", type: "lora", baseModel: "Flux.1 D" });
  await failure(admin, "lookup", { url: "https://civitai.com/models/1", type: "lora" });
  const installed = data(
    await call(admin, "import", {
      url: "https://civitai.com/models/1?modelVersionId=2",
      install: true,
    }),
  );
  assert.equal(installed.queued, 1);
  assert.deepEqual(
    seen.slice(-2).map((entry) => entry.path),
    ["/api/gallery/import/link", "/api/library/imports/imp-glow/download"],
  );
  const updates = data(await call(admin, "updates", { action: "check", query: "glow" }));
  assert.deepEqual(seen.at(-1).body, { keys: ["loras/glow.safetensors"] });
  assert.deepEqual(updates.updates, [{ key: "loras/glow.safetensors", state: "current" }]);
  await failure(admin, "updates", { action: "check", query: "nothing like it" });
  // A Reddit post becomes uploads, as the gallery's Import › From URL does; one import record goes.
  assert.equal(
    data(
      await call(admin, "import", { url: "https://www.reddit.com/r/pics/comments/abc123/a_post/" }),
    ).imported,
    2,
  );
  assert.equal(seen.at(-1).path, "/api/gallery/import/link");
  await call(admin, "imports", { action: "remove", id: "imp-glow" });
  assert.deepEqual(
    [seen.at(-1).method, seen.at(-1).path],
    ["DELETE", "/api/library/imports/imp-glow"],
  );

  // Maintenance: a migration dry run unless apply, unfinished jobs, the global pause and duplicates.
  assert.equal(data(await call(admin, "maintenance", { action: "migrations" })).apply, false);
  assert.equal(
    data(await call(admin, "maintenance", { action: "migrations", apply: true })).apply,
    true,
  );
  assert.deepEqual(data(await call(admin, "maintenance", { action: "unfinished" })).jobs[0], {
    owner_id: "stable-user",
    job_id: "stuck",
    status: "running",
    kind: "video",
    created_at: "",
  });
  await call(admin, "maintenance", {
    action: "delete_unfinished",
    owner_id: "stable-user",
    job_id: "stuck",
  });
  assert.deepEqual(
    [seen.at(-1).path, seen.at(-1).body],
    ["/api/maintenance/unfinished/delete", { ownerId: "stable-user", id: "stuck" }],
  );
  await call(admin, "maintenance", { action: "pause_all" });
  assert.equal(seen.at(-1).path, "/api/queue/pause-all");
  assert.equal(data(await call(admin, "maintenance", { action: "duplicates" })).hash, "dup-hash");
  await call(admin, "maintenance", { action: "merge_duplicates", hash: "dup-hash" });
  assert.deepEqual(seen.at(-1).body, { hash: "dup-hash" });
  await failure(admin, "maintenance", { action: "pause_all", apply: true });

  // Settings reads Studio-wide values by key and changes only those it shows.
  const deployment = {
    defaults: {
      image: { key: "STUDIO_DEFAULT_IMAGE_PROFILE", configured: "", effective: "image:a" },
      video: { key: "STUDIO_DEFAULT_VIDEO_PROFILE", configured: "video:b", effective: "video:b" },
      text: { key: "STUDIO_DEFAULT_TEXT_PROFILE", configured: "", effective: "", locked: true },
      textModels: ["local/auto"],
      profiles: [],
    },
    work: { videoSeconds: { key: "STUDIO_VIDEO_SECONDS", value: 5 } },
    catalogue: [
      { key: "STUDIO_GALLERY_TITLES", label: "Gallery Titles", value: true },
      { key: "STUDIO_USAGE_STATISTICS", label: "Collect Usage Statistics", value: false },
    ],
    dream: {
      dailyImagesLimit: { key: "STUDIO_DREAM_MAX_DAILY_IMAGES", value: 500, bound: 10000 },
    },
  };
  f.app.get("/api/settings/deployment", (_req, res) => res.json({ ok: true, ...deployment }));
  f.app.post("/api/settings/deployment", record({ ok: true }));
  assert.deepEqual(data(await call(admin, "settings", {})).settings, {
    STUDIO_DEFAULT_IMAGE_PROFILE: { value: null, effective: "image:a" },
    STUDIO_DEFAULT_VIDEO_PROFILE: { value: "video:b", effective: "video:b" },
    STUDIO_DEFAULT_TEXT_PROFILE: { value: null, locked: true, effective: "" },
    STUDIO_VIDEO_SECONDS: { value: 5 },
    STUDIO_GALLERY_TITLES: { label: "Gallery Titles", value: true },
    STUDIO_DREAM_MAX_DAILY_IMAGES: { value: 500, max: 10000 },
  });
  await call(admin, "settings", {
    changes: [
      { key: "STUDIO_GALLERY_TITLES", value: false },
      { key: "STUDIO_VIDEO_SECONDS", value: null },
    ],
  });
  assert.deepEqual(
    seen.slice(-2).map((entry) => entry.body),
    [
      { key: "STUDIO_GALLERY_TITLES", value: false },
      { key: "STUDIO_VIDEO_SECONDS", value: null },
    ],
  );
  const changed = seen.length;
  await failure(admin, "settings", { changes: [{ key: "STUDIO_USAGE_STATISTICS", value: true }] });
  assert.equal(seen.length, changed);

  // An ordinary account's token has none of these and reaches none of their routes.
  const user = await f.client("", userToken);
  const before = seen.length;
  assert.equal((await toolNames(user)).includes("maintenance"), false);
  for (const [name, args] of [
    ["maintenance", { action: "migrations", apply: true }],
    ["import", { url: "https://civitai.com/models/1", install: true }],
    ["imports", { action: "remove", id: "imp-glow" }],
    ["updates", { action: "check", query: "glow" }],
    ["settings", { changes: [{ key: "STUDIO_GALLERY_TITLES", value: false }] }],
  ])
    await failure(user, name, args);
  assert.equal(seen.length, before);
});

test("Models tells a chat when a profile does best without LoRAs", async (t) => {
  const f = await fixture(t);
  await f.profiles([
    { ...imageProfile, capabilities: { ...imageProfile.capabilities, defaultLoras: false } },
  ]);
  const client = await f.client();
  const details = data(await call(client, "models", { profile_id: imageProfile.id }));
  assert.match(details.loras_note, /does best without LoRAs: add one only when the user names it/);
});

test("a set's note offers only the image names the set has", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  await call(client, "models", { profile_id: imageProfile.id });
  const generated = (args) =>
    call(client, "generate", { profile_id: imageProfile.id, ...args }).then(texts);
  const one = await generated({ prompts: ["A red barn"], count: 1 });
  assert.match(one, /Set 1\. /);
  assert.doesNotMatch(one, /"set 1 /);
  assert.match(
    await generated({ prompts: ["A blue barn", "A green barn"], count: 2 }),
    /Set 2 \("set 2 B": second image; "set 2 2b": item 2, image b\)\. /,
  );
});

test("a generate call is a set its ref reruns, reviews, shows and rates, wholly or by item and letter", async (t) => {
  const f = await fixture(t);
  f.app.post("/api/gallery/favorite", (_req, res) => res.json({ ok: true }));
  const client = await f.client();
  const first = await generate(client, {
    base: "A {} barn at noon",
    prompts: ["red", "blue"],
    count: 2,
  });
  assert.equal(first.set, "set 1");
  assert.deepEqual(
    f.submitted.splice(0).map((body) => [body.prompt, body.count]),
    [
      ["A red barn at noon", 2],
      ["A blue barn at noon", 2],
    ],
  );
  const [red, blue] = first.jobs.map((job) => f.jobs.get(job.job_id));
  for (const job of [red, blue])
    Object.assign(job, {
      status: "done",
      outputs: [0, 1].map((index) => ({ url: `/comfy/view?filename=${job.id}-${index}.png` })),
    });
  assert.equal(reviewed(await call(client, "review", { job_id: "set 1" })).length, 4);
  const shown = texts(await call(client, "result", { job_id: "set 1" }));
  assert.match(shown, /\*\*#1–#4\*\*/);
  assert.match(shown, /^4 results are ready\./m);
  // "set 1 2b" is the second item's second image.
  assert.equal(
    (await call(client, "gallery", { action: "like", results: ["set 1 2b"] })).isError,
    undefined,
  );
  assert.deepEqual(f.requests.at(-1).body.ids, [`/comfy/view?filename=${blue.id}-1.png`]);
  assert.equal(
    (await call(client, "gallery", { action: "like", results: ["set 1 D"] })).isError,
    undefined,
  );
  assert.deepEqual(f.requests.at(-1).body.ids, [`/comfy/view?filename=${blue.id}-1.png`]);
  assert.equal(
    (await call(client, "gallery", { action: "dislike", results: ["set 1"] })).isError,
    undefined,
  );
  assert.equal(f.requests.at(-1).body.ids.length, 4);

  const changed = data(
    await call(client, "reuse", {
      job_id: "set 1",
      swap: [{ from: "RED", to: "green" }],
      add: "in fog",
    }),
  );
  assert.equal(changed.set, "set 2");
  assert.deepEqual(
    f.submitted.splice(0).map((body) => [body.prompt, body.count]),
    [
      ["A green barn at noon, in fog", 2],
      ["A blue barn at noon, in fog", 2],
    ],
  );
  red.status = "failed";
  await call(client, "reuse", { job_id: "set 1", only: "failed" });
  assert.deepEqual(
    f.submitted.splice(0).map((body) => [body.prompt, body.count]),
    [["A red barn at noon", 2]],
  );
  blue.outputs[1].rating = "disliked";
  await call(client, "reuse", { job_id: "set 1", only: "disliked" });
  assert.deepEqual(
    f.submitted.splice(0).map((body) => [body.prompt, body.count]),
    [["A blue barn at noon", 1]],
  );
  await failure(client, "reuse", { job_id: "set 1", swap: [{ from: "purple", to: "gold" }] });
  await failure(client, "reuse", { job_id: "set 1", prompt: "A barn" });
  await failure(client, "reuse", { job_id: "set 9" });
  assert.equal(f.submitted.length, 0);
});

test("set positions survive identical revisions, split image jobs and partial admission", async (t) => {
  const f = await fixture(t);
  await f.profiles([
    { ...imageProfile, capabilities: { ...imageProfile.capabilities, batch: false } },
  ]);
  const client = await f.client();
  const set = await generate(client, { prompts: ["A red barn", "A blue barn"], count: 3 });
  const jobs = set.jobs.map(({ job_id }) => f.jobs.get(job_id));
  for (const job of jobs)
    Object.assign(job, {
      status: "done",
      outputs: Array.from({ length: job.settings.count }, (_, index) => ({
        url: `/comfy/view?filename=${job.id}-${index}.png`,
      })),
    });
  f.app.post("/api/gallery/favorite", (_req, res) => res.json({ ok: true }));
  assert.equal(
    (await call(client, "gallery", { action: "like", results: ["set 1 2c"] })).isError,
    undefined,
  );
  assert.deepEqual(f.requests.at(-1).body.ids, [
    `/comfy/view?filename=${jobs.at(-1).id}-${jobs.at(-1).settings.count - 1}.png`,
  ]);
  f.submitted.length = 0;
  const revised = data(
    await call(client, "reuse", { job_id: "set 1", swap: [{ from: "blue", to: "red" }] }),
  );
  assert.equal(
    f.submitted.reduce((sum, job) => sum + job.count, 0),
    6,
  );
  assert.ok(f.submitted.every((job) => job.prompt === "A red barn"));
  for (const { job_id } of revised.jobs) {
    const job = f.jobs.get(job_id);
    Object.assign(job, {
      status: "done",
      outputs: [{ url: `/comfy/view?filename=${job.id}.png` }],
    });
  }
  assert.equal(
    (await call(client, "gallery", { action: "like", results: ["set 2 2c"] })).isError,
    undefined,
  );
  assert.deepEqual(f.requests.at(-1).body.ids, [
    `/comfy/view?filename=${revised.jobs.at(-1).job_id}.png`,
  ]);
  f.failAfter(f.submitted.length + 1);
  const partial = await generate(client, { prompts: ["A green barn", "A blue barn"], count: 1 });
  assert.equal(partial.set, "set 3");
  const missing = await call(client, "reuse", { job_id: "set 3 2" });
  assert.equal(missing.isError, true);
  assert.match(texts(missing), /was not queued/);
  const foreign = await call(await f.client("bob"), "reuse", { job_id: "set 1" });
  assert.equal(foreign.isError, true);
  assert.match(texts(foreign), /no set 1/);
});

test("one set review includes images beyond the submission batch boundary", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const made = await generate(client, {
    prompts: [
      "A fox",
      "A gull",
      "A barn",
      "A lake",
      "A coat",
      "A boat",
      "A forest",
      "A hill",
      "A beach",
      "A horse",
      "A flower",
    ],
    count: 1,
  });
  for (const { job_id } of made.jobs) {
    const job = f.jobs.get(job_id);
    Object.assign(job, {
      status: "done",
      outputs: [{ url: `/comfy/view?filename=${job_id}.png` }],
    });
  }
  assert.equal(reviewed(await call(client, "review", { job_id: made.set })).length, 11);
  f.app.post("/api/gallery/favorite", (_req, res) => res.json({ ok: true }));
  assert.equal(
    (await call(client, "gallery", { action: "like", results: ["set 1 K"] })).isError,
    undefined,
  );
  assert.deepEqual(f.requests.at(-1).body.ids, [
    `/comfy/view?filename=${made.jobs.at(-1).job_id}.png`,
  ]);
});

test("set reruns retain accepted groups when a later model refuses, and when the reply is interrupted", async (t) => {
  const f = await fixture(t);
  const other = { ...imageProfile, id: "fixture-image-other", label: "Other" };
  await f.profiles([imageProfile, other]);
  const client = await f.client();
  const original = data(
    await call(client, "generate", {
      profile_ids: [imageProfile.id, other.id],
      prompts: ["A fox"],
      count: 1,
    }),
  );
  f.failAfter(3);
  const partial = await call(client, "reuse", { job_id: original.set });
  assert.equal(partial.isError, undefined);
  assert.equal(data(partial).set, "set 2");
  assert.equal(data(partial).jobs.length, 1);
  assert.equal(f.submitted.length, 3);
  assert.match(texts(partial), /accepted before the reply was interrupted/);
  assert.match(texts(partial), /never resubmit/);
  f.failAfter(Infinity);
  t.mock.method(McpMedia.prototype, "finishTimes", async () => {
    throw new Error("ETA interrupted");
  });
  const rerun = await call(client, "reuse", { job_id: "set 2" });
  assert.equal(rerun.isError, undefined);
  assert.equal(data(rerun).set, "set 3");
  assert.equal(data(rerun).jobs.length, 1);
  assert.equal(f.submitted.length, 4);
  assert.equal(f.submitted.at(-1).profileId, imageProfile.id);
  assert.match(texts(rerun), /ETA interrupted/);
});

test("set reruns refuse changed project constraints before admission and preserve matching settings", async (t) => {
  const f = await fixture(t);
  const other = { ...imageProfile, id: "fixture-image-other", label: "Other" };
  await f.profiles([imageProfile, other]);
  let project = null;
  f.app.post("/api/dream/projects/activity", (_req, res) => res.json({ project }));
  const client = await chat(t, f, "alice", "rerun-constraints");
  const original = await generate(client, {
    prompts: ["A fox"],
    aspect: "landscape",
    loras: [{ name: "fixture-effect", strength: 0.8 }],
  });
  const saved = structuredClone(f.submitted[0]);
  const constraints = { profiles: [], aspects: [], resolutions: [], loras: [], ranges: {} };
  project = {
    id: "foxes",
    name: "Foxes",
    brief: { description: "", styles: "", avoid: "" },
    constraints,
  };
  for (const change of [
    { loras: "none" },
    { profiles: [other.id] },
    { aspects: ["portrait"] },
    { resolutions: ["2K"] },
  ]) {
    project.constraints = { ...constraints, ...change };
    const refused = await call(client, "reuse", { job_id: original.set });
    assert.equal(refused.isError, true);
    assert.match(texts(refused), /conflicts with Foxes's current constraints/);
    assert.equal(f.submitted.length, 1);
  }
  project.constraints = { ...constraints, profiles: [imageProfile.id], aspects: ["landscape"] };
  assert.equal((await call(client, "reuse", { job_id: original.set })).isError, undefined);
  assert.equal(f.submitted.length, 2);
  for (const key of ["prompt", "profileId", "count", "width", "height", "loras"])
    assert.deepEqual(f.submitted[1][key], saved[key]);
});

test("single-result reuse checks the attached project against the effective run", async (t) => {
  const f = await fixture(t);
  const profile = {
    ...imageProfile,
    defaults: { ...imageProfile.defaults, width: 1024, height: 768 },
  };
  const other = {
    ...profile,
    id: "other-image",
    label: "Other Image",
    defaults: { ...profile.defaults, resolution: "1K" },
    options: { ...profile.options, resolutions: ["1K", "2K"] },
  };
  const video = {
    ...videoProfile,
    defaults: { ...videoProfile.defaults, width: 1024, height: 768 },
    mediaInputs: [{ ...imageProfile.mediaInputs[0], role: "start" }],
    aspectPolicy: "reference",
  };
  const otherVideo = { ...video, id: "other-video", label: "Other Video", ready: false };
  await f.profiles([profile, other, video, otherVideo]);
  let project = null;
  f.app.post("/api/dream/projects/activity", (_req, res) => res.json({ project }));
  const client = await chat(t, f, "alice", "reuse-project");
  const original = await generate(client, {
    prompts: ["A fox"],
    loras: [{ name: "fixture-effect", strength: 0.8 }],
  });
  finish(f);
  const job_id = original.jobs[0].ref;
  const base = {
    profiles: [profile.id],
    loras: [],
    aspects: ["landscape"],
    resolutions: ["1K"],
    ranges: {},
  };
  project = {
    id: "foxes",
    name: "Foxes",
    brief: { description: "", styles: "", avoid: "lantern" },
    constraints: base,
  };
  const blocked = async (change, args, reason) => {
    project.constraints = { ...base, ...change };
    const submitted = f.submitted.length;
    const refused = await call(client, "reuse", { job_id, ...args });
    assert.equal(refused.isError, true);
    assert.match(texts(refused), reason);
    assert.equal(f.submitted.length, submitted);
  };
  await blocked({ loras: "none" }, {}, /This LoRA stack conflicts with Foxes/);
  await blocked({ profiles: [other.id] }, {}, /Fixture Image conflicts with Foxes/);
  await blocked({ aspects: ["portrait"] }, {}, /1024×768 aspect conflicts with Foxes/);
  await blocked({ resolutions: ["2K"] }, {}, /1024×768 size conflicts with Foxes/);
  await blocked({}, { prompt: "A fox with a lantern" }, /which Foxes avoids/);
  await blocked({}, { profile_id: other.id }, /Other Image conflicts with Foxes/);
  // A retarget drops the LoRA. Its effective settings can fit even though the source's do not.
  project.constraints = {
    profiles: [other.id],
    loras: "none",
    aspects: ["landscape"],
    resolutions: [],
    ranges: {},
  };
  data(await call(client, "reuse", { job_id, profile_id: other.id }));
  assert.deepEqual(f.submitted.at(-1).loras, []);

  project.constraints = base;
  data(await call(client, "reuse", { job_id }));
  assert.deepEqual(f.submitted.at(-1).loras, f.submitted[0].loras);

  const animate = { mode: "animate", profile_id: video.id };
  await blocked({ profiles: [otherVideo.id] }, animate, /Fixture Video conflicts with Foxes/);
  await blocked({ aspects: ["portrait"] }, animate, /1024×768 aspect conflicts with Foxes/);
  await blocked({ resolutions: ["2K"] }, animate, /1024×768 size conflicts with Foxes/);
  project.constraints = { ...base, profiles: [video.id], loras: "none" };
  const animated = data(await call(client, "reuse", { job_id, ...animate }));
  finish(f, "mp4");
  const extend = { job_id: animated.jobs[0].ref, mode: "extend" };
  await blocked({ resolutions: ["2K"] }, extend, /1024×768 size conflicts with Foxes/);
  await blocked({ profiles: [otherVideo.id] }, extend, /Fixture Video conflicts with Foxes/);
  project.constraints = { ...base, profiles: [video.id] };
  data(await call(client, "reuse", extend));
  assert.equal(f.submitted.at(-1).profileId, video.id);

  project.constraints = { ...base, profiles: [other.id], resolutions: ["2K"] };
  const native = await generate(client, { profile_id: other.id });
  finish(f);
  data(await call(client, "reuse", { job_id: native.jobs[0].ref }));
  assert.equal(f.submitted.at(-1).resolution, "2K");
});

test("axis varies one thing at one seed, one image each, as a lettered side-by-side comparison", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const reply = await call(client, "generate", {
    profile_id: imageProfile.id,
    base: "Portrait of a woman with {} hair",
    prompts: ["red", "black", "blonde"],
    axis: "hair colour",
    seed: 7,
  });
  assert.deepEqual(
    f.submitted.splice(0).map((body) => [body.prompt, body.seed, body.count]),
    [
      ["Portrait of a woman with red hair", "7", 1],
      ["Portrait of a woman with black hair", "7", 1],
      ["Portrait of a woman with blonde hair", "7", 1],
    ],
  );
  const posted = f.requests.find((request) => request.path === "/comparisons").body;
  assert.deepEqual(posted.labels, ["A · red", "B · black", "C · blonde"]);
  assert.equal(posted.axis, "hair colour");
  assert.match(texts(reply), /Compare Side by Side/);
  assert.match(texts(reply), /options A–C varying hair colour/);

  const sweep = data(
    await call(client, "generate", {
      profile_id: imageProfile.id,
      prompts: ["A cat"],
      loras: [{ name: "fixture-effect" }],
      axis: "strength",
      strengths: [0.4, 0.8],
      captions: ["Light effect", "Strong effect"],
    }),
  );
  assert.deepEqual(
    f.submitted.splice(0).map((body) => [body.loras[0].strength, body.resultSet.caption]),
    [
      [0.4, "Light effect"],
      [0.8, "Strong effect"],
    ],
  );
  finish(f);
  const shown = await call(client, "result", { job_id: sweep.sets[1].jobs[0].ref });
  assert.equal(data(shown).outputs[0].caption, "Strong effect");
  assert.match(texts(shown), /\n\nStrong effect$/);
  const recipe = {
    profile_id: imageProfile.id,
    prompts: ["A cat beside a lamp"],
    loras: [{ name: "fixture-effect" }, { name: "fixture-unknown", strength: 0.6 }],
    strengths: "sweep",
    seed: 0,
  };
  const preview = await call(client, "generate", { ...recipe, preview: true });
  assert.match(texts(preview), /LoRA: Without LoRA, /);
  assert.equal(f.submitted.length, 0);
  const invalid = await call(client, "generate", { ...recipe, strengths: [0, 0.8, 8] });
  assert.equal(invalid.isError, true);
  assert.match(texts(invalid), /supports strength 0.2 to 1.2/);
  assert.equal(f.submitted.length, 0);
  const controlled = await call(client, "generate", recipe);
  assert.match(texts(controlled), /varying LoRA Strength/);
  const tested = f.submitted.splice(0);
  assert.deepEqual(
    tested.map((body) => [
      body.prompt,
      body.seed,
      body.count,
      body.loras.find(({ name }) => name === "fixture-effect.safetensors")?.strength ?? 0,
      body.loras.find(({ name }) => name === "fixture-unknown.safetensors")?.strength,
    ]),
    [0, 0.6, 0.8, 1].map((strength) => [recipe.prompts[0], "0", 1, strength, 0.6]),
  );
  await f.profiles([{ ...imageProfile, maxLoras: 1 }]);
  const oversized = await call(client, "generate", { ...recipe, strengths: [0, 0.8] });
  assert.equal(oversized.isError, true);
  assert.match(texts(oversized), /takes at most 1 enabled LoRAs/);
  assert.equal(f.submitted.length, 0);
  const neutral = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A cat beside a lamp"],
    loras: [
      { name: "fixture-effect", strength: 0.8 },
      ...Array.from({ length: 8 }, () => ({ name: "fixture-unknown", strength: 0 })),
    ],
  });
  assert.equal(neutral.isError, undefined);
  assert.deepEqual(
    f.submitted.splice(0).map(({ loras }) => loras.map(({ name }) => name)),
    [["fixture-effect.safetensors"]],
  );
  const comparisonProfiles = [
    imageProfile,
    ...Array.from({ length: 10 }, (_, index) => ({
      ...imageProfile,
      id: `fixture-image-other-${index}`,
      label: `Other ${index}`,
    })),
  ];
  await f.profiles(comparisonProfiles);
  const profile_ids = comparisonProfiles.map(({ id }) => id);
  const models = await call(client, "generate", {
    prompts: ["A cat"],
    profile_ids,
    axis: "profile",
    seed: 9,
  });
  assert.equal(models.isError, undefined);
  assert.deepEqual(
    f.submitted.splice(0).map((body) => [body.profileId, body.seed, body.count]),
    profile_ids.map((id) => [id, "9", 1]),
  );
  const refused = await call(client, "generate", { prompts: ["A cat"], profile_ids });
  assert.equal(refused.isError, true);
  assert.match(texts(refused), /up to 10 profile_ids for a generation without an axis/);
  await failure(client, "generate", { prompts: ["A cat"], axis: "hair colour" });
  assert.equal(f.submitted.length, 0);
});

test("MCP compares ten scenes across ten models as ten real Gallery comparisons", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const profiles = Array.from({ length: 10 }, (_, index) => ({
    ...imageProfile,
    id: `fixture-matrix-${index}`,
    label: `Model ${index + 1}`,
    backend: "radiance",
    backendOptions: [],
  }));
  await f.profiles(profiles);
  const prompts = Array.from({ length: 10 }, (_, index) => `Scene ${index + 1} with a blue bird`);
  const titles = prompts.map((_, index) => `Blue Bird Workshop ${index + 1}`);
  const args = {
    prompts,
    titles,
    profile_ids: profiles.map(({ id }) => id),
    axis: "Model",
    loras: [],
    seed: 41,
  };
  const reply = await call(client, "generate", args);
  const output = data(reply);
  assert.equal(reply.isError, undefined);
  assert.equal(f.submitted.length, 100);
  assert.equal(output.comparisons.length, 10);
  assert.match(texts(reply), /Saved 10 of 10 requested side-by-side comparisons/);
  const saved = f.requests.filter((request) => request.path === "/comparisons");
  for (const [index, prompt] of prompts.entries()) {
    const expected = f.submitted.filter((body) => body.prompt === prompt);
    assert.deepEqual(
      expected.map(({ profileId }) => profileId),
      args.profile_ids,
    );
    assert.ok(
      expected.every(
        ({ seed, profileBackend }) => seed === String(41 + index) && profileBackend === "radiance",
      ),
    );
    const row = saved.find(({ body }) => body.jobIds[0] === expected[0].clientJobId);
    assert.ok(row, `comparison saved for scene ${index + 1}`);
    assert.equal(row.body.title, titles[index]);
    assert.deepEqual(
      row.body.jobIds,
      expected.map(({ clientJobId }) => clientJobId),
    );
    assert.match(comparisonOf(f, output.comparisons[index].link), /^fixture-comparison-/);
  }
});

test("MCP preserves supplied prompts and removes what explicit exclusions name", async (t) => {
  const f = await fixture(t);
  const client = await f.client();
  const taste = {
    preferences: {
      prefer: "No buttons.",
      favourites: { models: [imageProfile.id], loras: ["film"] },
      exclusions: ["smoking", "laundry rooms"],
    },
  };
  f.app.get("/api/taste", (_req, res) => res.json(taste));
  await call(client, "models", { profile_id: imageProfile.id });
  const first = await call(client, "generate", {
    profile_id: imageProfile.id,
    prompts: ["A coat with buttons"],
  });
  assert.match(texts(first), /user excludes[^:]*: smoking, laundry rooms/);
  assert.equal(f.submitted.at(-1).prompt, "A coat with buttons");
  const cleaned = await call(client, "generate", { prompts: ["A red coat, no smoking"] });
  assert.match(texts(cleaned), /Removed for the user's Taste exclusions: "smoking"\./);
  assert.equal(f.submitted.at(-1).prompt, "A red coat");
  assert.deepEqual(f.submitted.at(-1).excluded, ["smoking"]);
  const beforeRefusals = f.submitted.length;
  for (const [prompt, expected] of [
    ["Laundry rooms", /"Laundry rooms", which your Taste Profile excludes/],
    ["Same as above, but switch to silk", /depends on an earlier prompt or image/],
  ]) {
    const refused = await call(client, "generate", { prompts: [prompt] });
    assert.equal(refused.isError, true);
    assert.match(texts(refused), expected);
  }
  assert.equal(f.submitted.length, beforeRefusals);
  const reply = await call(client, "generate", { prompts: ["A woollen coat"] });
  assert.doesNotMatch(texts(reply), /The user's brief|the user's favourite/);
  assert.equal(f.submitted.at(-1).prompt, "A woollen coat");
  assert.equal(f.submitted.at(-1).profileId, imageProfile.id);
  assert.doesNotMatch(
    texts(await call(await f.client(), "generate", { prompts: ["A cotton coat"] })),
    /The user's brief/,
  );
  taste.preferences.prefer = "Always photographic. No visible text, wool or buttons.";
  let reflectionRequests = 0;
  f.app.get("/api/taste/reflection", (_req, res) => {
    reflectionRequests++;
    res.json({ converging: true });
  });
  const prompt = "A CGI coat with a visible text label and wool buttons";
  const submitted = f.submitted.length;
  const preview = await call(client, "generate", { prompts: [prompt], preview: true });
  assert.equal(preview.isError, undefined);
  assert.doesNotMatch(
    texts(preview),
    /always photographic|converging on one look|your Taste Profile avoids/,
  );
  assert.equal(f.submitted.length, submitted);
  const outcome = await call(client, "generate", { prompts: [prompt] });
  assert.equal(outcome.isError, undefined);
  assert.equal(f.submitted.at(-1).prompt, prompt);
  assert.equal(reflectionRequests, 0);
});
