/// <reference lib="es2024.promise" />

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { ModelProfile } from "./models.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "studio-worker-models-"));
process.env.STUDIO_ENV_FILE = path.join(scratch, ".env");
process.env.STUDIO_DATA_DIR = scratch;
process.env.STUDIO_WORKER_TOKEN = "worker-test-fixture";
for (const key of [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
])
  delete process.env[key];
const { reloadWorkers } = await import("../runtime/workers.ts");
const useWorker = (url: string) => {
  process.env.STUDIO_WORKERS = JSON.stringify([
    { id: "primary", url, capabilities: ["image", "video", "upscale", "models"] },
  ]);
  return reloadWorkers();
};
const worker = await import("./worker-models.ts");
const downloads = await import("./downloads.ts");

test("worker model transport pins the backend, streams Unicode-labelled weights and refuses redirects", async (t) => {
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const data = Buffer.from("weight bytes");
  const sha256 = crypto.createHash("sha256").update(data).digest("hex");
  const requests: { path: string; headers: http.IncomingHttpHeaders }[] = [];
  let releaseInventory: (() => void) | undefined;
  let holdInventory = false;
  let redirect = false;
  let files: { path: string; size: number; mtimeMs: number }[] = [];
  const server = http.createServer(async (req, res) => {
    requests.push({ path: req.url!, headers: req.headers });
    assert.equal(req.headers["x-studio-worker-token"], "worker-test-fixture");
    assert.equal(req.headers.authorization, undefined);
    if (redirect) {
      res.writeHead(302, { location: "/elsewhere" });
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    if (req.url === "/studio/worker/models") {
      if (holdInventory)
        await new Promise<void>((resolve) => {
          releaseInventory = resolve;
        });
      res.end(JSON.stringify({ ok: true, files, paused: [], space: {}, writable: true }));
    } else if (req.url === "/studio/worker/models/file") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(String(Buffer.concat(chunks)));
      res.end(
        JSON.stringify({
          ok: true,
          size: files.length ? data.length : 0,
          partialBytes: 0,
          ...(body.action === "hash" ? { sha256 } : {}),
        }),
      );
    } else if (req.url!.startsWith("/studio/worker/models/upload?")) {
      const received = [];
      for await (const chunk of req) received.push(chunk);
      assert.deepEqual(Buffer.concat(received), data);
      assert.equal(
        JSON.parse(req.headers["x-studio-model-metadata"] as string).label,
        "Model — 品質",
      );
      files = [{ path: "loras/model.safetensors", size: data.length, mtimeMs: 1 }];
      res.end(JSON.stringify({ ok: true, size: data.length }));
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  useWorker("http://127.0.0.1:1");
  process.env.STUDIO_MODEL_LIBRARY_URL = url;
  t.after(() => delete process.env.STUDIO_MODEL_LIBRARY_URL);
  await worker.refreshWorkerModels({ force: true });

  const nativeFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = nativeFetch;
  });
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith("https://huggingface.co/"))
      return new Response(data, { headers: { "content-length": String(data.length) } });
    return nativeFetch(input, init);
  };
  downloads.startDownload({
    id: "unicode-model",
    folder: "loras",
    file: "model.safetensors",
    label: "Model — 品質",
    sha256,
    bytes: data.length,
    url: "https://huggingface.co/example/resolve/main/model.safetensors",
  });
  let finished;
  for (let i = 0; i < 100; i++) {
    finished = downloads.downloadState().recent.find((item) => item.id === "unicode-model");
    if (finished) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(finished?.status, "done", finished?.error);
  assert.deepEqual(worker.installedWorkerFiles(worker.workerInventory()), {
    loras: ["model.safetensors"],
  });
  const upload = requests.find((item) => item.path.includes("/upload?"));
  assert.ok(upload);
  assert.equal(new URL(upload.path, url).searchParams.get("sha256"), sha256);
  assert.equal(
    JSON.parse(upload.headers["x-studio-model-metadata"] as string).source,
    crypto
      .createHash("sha256")
      .update("https://huggingface.co/example/resolve/main/model.safetensors")
      .digest("hex"),
  );

  const { matchResources } = await import("../civitai/import.ts");
  const matched = await matchResources({
    resources: [
      { folder: "loras", file: "model.safetensors", bytes: data.length, sha256, supported: true },
    ],
  });
  assert.equal(matched.resources[0].status, "installed");
  assert.equal(matched.resources[0].unverified, undefined);

  const express = (await import("express")).default;
  const { registerModelDownloadRoutes } = await import("./download-routes.ts");
  const app = express();
  app.use(express.json());
  registerModelDownloadRoutes(app, {
    loadComfyContext: async () => ({ info: {}, stats: {}, fetchedAt: 0 }),
  });
  const api = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => api.once("listening", resolve));
  t.after(() => {
    api.closeAllConnections();
    api.close();
  });
  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  // The manifest and token routes are gone: models come through Downloads, tokens from the environment.
  for (const route of [
    "/api/models/manifest",
    "/api/models/manifest/restore",
    "/api/settings/hf-token",
  ]) {
    assert.equal((await nativeFetch(`${apiUrl}${route}`, { method: "POST" })).status, 404, route);
  }

  holdInventory = true;
  const pending = worker.refreshWorkerModels({ force: true });
  while (!releaseInventory) await new Promise((resolve) => setTimeout(resolve, 1));
  delete process.env.STUDIO_MODEL_LIBRARY_URL;
  useWorker("http://127.0.0.1:1");
  releaseInventory!();
  await pending;
  assert.equal(
    worker.workerInventory().writable,
    false,
    "An old response cannot become the new worker inventory.",
  );
  assert.equal(
    worker.workerCopy({ folder: "loras", file: "model.safetensors", workerUrl: url })!.size,
    data.length,
    "Pinned operations retain the inventory of their own endpoint.",
  );
  assert.equal(worker.workerCopy({ folder: "loras", file: "model.safetensors" }), undefined);
  holdInventory = false;
  redirect = true;
  await assert.rejects(
    worker.workerModelFile({ folder: "loras", file: "model.safetensors", workerUrl: url }),
  );
  assert.equal(
    requests.some((item) => item.path === "/elsewhere"),
    false,
  );
  delete process.env.STUDIO_WORKER_TOKEN;
  await assert.rejects(
    worker.workerModelFile({ folder: "loras", file: "model.safetensors", workerUrl: url }),
    /STUDIO_WORKER_TOKEN/,
  );
});

test("Civitai matching reads the Model Library worker's files, not the image worker's", async (t) => {
  process.env.STUDIO_WORKER_TOKEN = "worker-test-fixture";
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        ok: true,
        files: [
          { path: "loras/kept.safetensors", size: 4096, mtimeMs: 1 },
          { path: "diffusion_models/variant.safetensors", size: 4096, mtimeMs: 1 },
        ],
        paused: [],
        space: {},
        writable: true,
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  process.env.STUDIO_WORKERS = JSON.stringify([
    { id: "image", url: "http://127.0.0.1:9", capabilities: ["image"] },
    {
      id: "library",
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      capabilities: ["models"],
    },
  ]);
  reloadWorkers();
  const { matchResources } = await import("../civitai/import.ts");
  const matched = await matchResources(
    {
      resources: [
        { folder: "loras", file: "kept.safetensors", nameOnly: true, supported: true },
        { folder: "checkpoints", file: "variant.safetensors", nameOnly: true, supported: true },
      ],
    },
    {
      profiles: [
        {
          id: "custom:combined",
          kind: "image",
          defaults: { model: "radiance-model-id" },
          backendOptions: [{ profile: { defaults: { model: "variant.safetensors" } } }],
        },
      ] as unknown as ModelProfile[],
    },
  );
  assert.equal(matched.resources[0].status, "installed");
  assert.equal(matched.resources[1].status, "installed");
  assert.equal(matched.resources[1].profileId, "custom:combined");
});

test("installed SHA-256 checks share a read and expire when the worker fingerprint changes", async (t) => {
  const model = "loras/model.safetensors";
  const keys = [model];
  let fingerprint = "initial";
  let sha256 = "a".repeat(64);
  let hashes = 0;
  let inventories = 0;
  process.env.STUDIO_MODEL_LIBRARY_URL = "https://model-hash.example.test";
  t.after(() => delete process.env.STUDIO_MODEL_LIBRARY_URL);
  const release = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/file")) {
      const body = JSON.parse(init?.body as string);
      assert.deepEqual(
        [body.action, body.folder, body.file],
        ["hash", "loras", "model.safetensors"],
      );
      hashes++;
      await release.promise;
      return Response.json({ ok: true, fingerprint, sha256 });
    }
    inventories++;
    return Response.json({
      ok: true,
      files: [{ path: model, size: 100, mtimeMs: 1, fingerprint }],
    });
  });
  const [first, second] = await Promise.all([
    worker.verifyWorkerFiles(keys),
    worker.verifyWorkerFiles(keys),
  ]);
  assert.equal(first.get(model)!.status, "checking");
  assert.equal(second.get(model)!.status, "checking");
  assert.equal(hashes, 1);
  release.resolve();
  await new Promise(setImmediate);
  assert.equal((await worker.verifyWorkerFiles(keys)).get(model)!.sha256, sha256);
  assert.deepEqual([inventories, hashes], [1, 1]);

  // The same name, byte count and mtime can now refer to different bytes.
  fingerprint = "changed";
  sha256 = "b".repeat(64);
  await worker.refreshWorkerModels({ force: true });
  assert.equal((await worker.verifyWorkerFiles(keys)).get(model)!.sha256, undefined);
  await new Promise(setImmediate);
  assert.equal((await worker.verifyWorkerFiles(keys)).get(model)!.sha256, sha256);
  assert.deepEqual([inventories, hashes], [2, 2]);
});
