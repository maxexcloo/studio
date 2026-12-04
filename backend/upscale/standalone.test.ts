import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import express from "express";

import type { QueueJob } from "../../frontend/src/types.ts";
import type { MediaItem } from "../../shared/media.ts";
import { Store } from "../domain/store.ts";
import { fakeKubernetes } from "../fixtures/fake-kubernetes.ts";
import { writeGalleryRows } from "../fixtures/gallery-rows.ts";
import { closeRuntimeDatabase, runtimeDatabase } from "../persistence/runtime.ts";

const runtime = fs.mkdtempSync(path.join(os.tmpdir(), "studio-standalone-upscale-import-"));
process.env.STUDIO_DATA_DIR = runtime;
test.after(() => {
  closeRuntimeDatabase(runtime);
  fs.rmSync(runtime, { recursive: true, force: true });
});
const { standaloneInfo } = await import("./standalone.ts");
const { reloadWorkers } = await import("../runtime/workers.ts");

test("parked SeedVR2 can be queued without a model library or a ComfyUI worker", async () => {
  assert.deepEqual(await standaloneInfo("seedvr2", { parked: true }), { upscaleReady: true });
});

test("the upscale menu lists an alternate engine only when its worker is ready", async (t) => {
  const previous = process.env.STUDIO_WORKERS;
  const { registerUpscaleRoutes } = await import("./routes.ts");
  process.env.STUDIO_WORKERS = JSON.stringify(
    ["flashvsr-plus", "kandinsky-video"].map((engine) => ({
      id: engine,
      backend: engine,
      url: `http://${engine}:8188`,
      capabilities: ["upscale"],
    })),
  );
  reloadWorkers();
  t.after(() => {
    if (previous === undefined) delete process.env.STUDIO_WORKERS;
    else process.env.STUDIO_WORKERS = previous;
    reloadWorkers();
  });

  const app = express();
  registerUpscaleRoutes(app, {
    async loadComfyContext(worker) {
      return { info: { upscaleReady: worker === "flashvsr-plus" } };
    },
    store: new Store(runtimeDatabase(runtime)),
    queue: { async tick() {} },
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const response = await fetch(
    `http://127.0.0.1:${port}/api/upscale/status?kind=video&engine=kandinsky-video`,
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.engines, ["flashvsr-plus"]);
  assert.equal(result.engine, "flashvsr-plus");
  assert.equal(result.ready, true);
});

test("the runtime poll updates offered upscale engines and forgets a restarted pod's inventory", async (t) => {
  const { createModelCatalogue } = await import("../model/catalogue.ts");
  const { loadRuntime } = await import("../runtime/bootstrap.ts");
  const { useWorkloadWorkers } = await import("../runtime/workers.ts");
  const { registerUpscaleRoutes } = await import("./routes.ts");
  const { upscaleEnginesKey } = await import("../runtime/workloads.ts");
  t.mock.timers.enable({ apis: ["setInterval"] });
  const token = process.env.STUDIO_WORKER_TOKEN;
  process.env.STUDIO_WORKER_TOKEN = "test-token";
  t.after(() => {
    if (token === undefined) delete process.env.STUDIO_WORKER_TOKEN;
    else process.env.STUDIO_WORKER_TOKEN = token;
  });

  const annotations: Record<string, string> = {
    "studio.excloo.dev/backend": "radiance",
    [upscaleEnginesKey]: "",
  };
  const kube = fakeKubernetes([
    {
      namespace: "radiance",
      name: "radiance",
      replicas: 1,
      workload: { kind: "image", pool: "gpu", gpus: 1, url: "http://radiance:8188", annotations },
    },
  ]);
  const control = (await loadRuntime(
    { STUDIO_KUBERNETES_NAMESPACES: "radiance", STUDIO_KUBERNETES_GPUS: '{"gpu":1}' },
    {
      dataDir: runtime,
      request: kube.request,
      fetchImpl: async () => new Response(null, { status: 503 }),
      onWorkloadsChanged: useWorkloadWorkers,
    },
  ))!;
  t.after(() => {
    control.stop();
    useWorkloadWorkers([]);
  });
  const poll = async () => {
    t.mock.timers.tick(30_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  const fetchStatus = fetch;
  let ready = true;
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(
      url,
      "http://radiance.radiance.svc.cluster.local:8188/kandinsky-image/studio/worker/upscale",
    );
    reads++;
    return Response.json({ engine: "kandinsky-image", ready });
  });
  const app = express();
  const store = new Store(runtimeDatabase(runtime));
  const { loadComfyContext } = createModelCatalogue({ store, runtime: control });
  registerUpscaleRoutes(app, {
    loadComfyContext,
    store,
    queue: { async tick() {} },
    controller: control.controller,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const status = () => fetchStatus(`http://127.0.0.1:${port}/api/upscale/status`);

  assert.equal((await status()).status, 503);
  annotations[upscaleEnginesKey] = "kandinsky-image";
  await poll();
  assert.deepEqual((await (await status()).json()).engines, ["kandinsky-image"]);
  await poll();
  assert.deepEqual((await (await status()).json()).engines, ["kandinsky-image"]);
  assert.equal(reads, 1);

  ready = false;
  const pod = kube.deployments.get("radiance/radiance")!.pods[0];
  pod.restarts++;
  await poll();
  assert.equal((await status()).status, 503);
  assert.equal(reads, 2);

  ready = true;
  pod.name = "radiance-replacement";
  await poll();
  assert.deepEqual((await (await status()).json()).engines, ["kandinsky-image"]);
  annotations[upscaleEnginesKey] = "";
  await poll();
  assert.equal((await status()).status, 503);
  assert.equal(reads, 3);

  delete annotations[upscaleEnginesKey];
  pod.labels = { [upscaleEnginesKey]: "kandinsky-image" };
  await poll();
  assert.deepEqual((await (await status()).json()).engines, ["kandinsky-image"]);
});

test("Gallery upscales keep the media kind and the Studio or MCP queue priority", async (t) => {
  const engines = { image: "seedvr2", video: "kandinsky-video" };
  const previous = process.env.STUDIO_WORKERS;
  process.env.STUDIO_WORKERS = JSON.stringify(
    Object.values(engines).map((engine) => ({
      id: engine,
      backend: engine,
      url: `http://${engine}:8188`,
      capabilities: ["upscale"],
    })),
  );
  reloadWorkers();
  t.after(() => {
    if (previous === undefined) delete process.env.STUDIO_WORKERS;
    else process.env.STUDIO_WORKERS = previous;
    reloadWorkers();
  });
  const { findDirectRoute } = await import("../domain/direct-route.ts");
  const { mediaRank } = await import("../domain/queue.ts");
  const { createMcpDomainRequest } = await import("../mcp/studio-requests.ts");
  const { registerUpscaleRoutes } = await import("./routes.ts");
  const app = express();
  const db = runtimeDatabase(runtime);
  const store = new Store(db);
  const cases = [
    ["video", true],
    ["image", true],
    ["video", false],
    ["image", false],
  ] as const;
  writeGalleryRows(
    db,
    cases.map(([kind, fromMcp]) => {
      const id = `${kind}-${fromMcp ? "mcp" : "studio"}`;
      const filename = `${id}.${kind === "video" ? "mp4" : "png"}`;
      return {
        id,
        type: kind,
        status: "done",
        url: `/comfy/view?filename=${filename}&subfolder=studio&type=media`,
        width: 96,
        height: 64,
        createdAt: new Date().toISOString(),
      };
    }),
  );
  registerUpscaleRoutes(app, {
    loadComfyContext: async () => ({ info: { upscaleReady: true } }),
    store,
    queue: { async tick() {} },
  });
  const request = createMcpDomainRequest({
    app,
    admit: async () => {
      throw new Error("Expected the upscale route.");
    },
    ownsItem: () => false,
  });
  const route = "/api/upscale";
  const results = [];
  for (const [kind, fromMcp] of cases) {
    const galleryItemId = `${kind}-${fromMcp ? "mcp" : "studio"}`;
    const body = { galleryItemId, engine: engines[kind] };
    const result = fromMcp
      ? await request("POST", route, body, "", undefined)
      : await findDirectRoute(app, "POST", route)!.run(undefined, { params: {}, query: {}, body });
    assert.ok("payload" in result);
    assert.equal(result.status, 200, JSON.stringify(result.payload));
    const job = store.job("", result.payload.jobId as string);
    assert.ok(job);
    results.push(job);
  }
  results.sort((a, b) => mediaRank(a) - mediaRank(b));
  assert.deepEqual(
    results.map(({ input, priority }) => [input.galleryItemId, priority]),
    [
      ["image-studio", 0],
      ["image-mcp", 1],
      ["video-studio", 0],
      ["video-mcp", 1],
    ],
  );
});

for (const [mode, engine = "seedvr2", kind = "image"] of [
  ["Gallery"],
  ["Gallery deleted while running"],
  ["Smart"],
  ["Smart after saving was interrupted"],
  ["Kandinsky image", "kandinsky-image"],
  ["Kandinsky video", "kandinsky-video", "video"],
  ["FlashVSR+", "flashvsr-plus", "video"],
]) {
  const smart = mode.startsWith("Smart");
  const replay = mode === "Smart after saving was interrupted";
  const deleting = mode === "Gallery deleted while running";
  test(
    deleting
      ? "Deleting a Gallery item while its standalone upscale runs also removes the late output"
      : `${mode} Upscale saves a standalone result and reconnects without submitting twice`,
    { timeout: 20000 },
    async (t) => {
      const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "studio-standalone-upscale-"));
      const png = fs.readFileSync(new URL("../fixtures/images/workflow-only.png", import.meta.url));
      fs.mkdirSync(path.join(scratch, "media", "studio"), { recursive: true });
      const video = kind === "video";
      const ext = video ? "mp4" : "png";
      const bytes = video
        ? fs.readFileSync(new URL("../../tests/browser/media/dream-preview.mp4", import.meta.url))
        : png;
      fs.writeFileSync(path.join(scratch, "media", "studio", "source." + ext), bytes);
      const db = runtimeDatabase(scratch);
      const source = {
        id: "source",
        url: `/comfy/view?filename=source.${ext}&subfolder=studio&type=media`,
        type: kind,
        status: "done",
        createdAt: new Date().toISOString(),
      };
      let recorded;
      if (replay) {
        const store = new Store(db);
        const session = store.createSession("");
        const parent = store.enqueue(
          "",
          session.id,
          { kind: "image", autoUpscale: { quality: "fast" } },
          "image",
          undefined,
          "worker:radiance",
        );
        store.save({
          ...parent,
          status: "saving",
          smartUpscale: { worker: "standalone", quality: "fast" },
        });
        const child = store.enqueue(
          "",
          session.id,
          { galleryItemId: source.id, upscaleBody: { quality: "fast" } },
          "upscale",
          parent.id,
          "worker:standalone",
        );
        recorded = { parent, child };
      }
      writeGalleryRows(db, [{ ...source, ...(recorded && { jobId: recorded.parent.id }) }]);
      closeRuntimeDatabase(scratch);
      if (smart) {
        const workflowFolder = path.join(scratch, "workflows");
        fs.mkdirSync(workflowFolder, { recursive: true });
        fs.copyFileSync(
          new URL("../../config/profiles/radiance-qwen-image.json", import.meta.url),
          path.join(workflowFolder, "radiance-qwen-image.json"),
        );
      }
      const credential = randomUUID();
      let sent: URL | undefined;
      let done = false;
      let submissions = 0;
      const route = "/studio/worker/upscale";
      const worker = http.createServer(async (req, res) => {
        const url = new URL(req.url!, "http://localhost");
        const send = (value: object) => {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(value));
        };
        if (url.pathname === "/v1/models") {
          send({ data: [{ id: "qwen-image-2.1-iq8r", state: "resident" }] });
        } else if (url.pathname === "/v1/images/generations") {
          for await (const _ of req) {
            // Drain the request before handing back the fixture.
          }
          send({ data: [{ b64_json: png.toString("base64") }] });
        } else if (req.headers["x-studio-worker-token"] !== credential) {
          res.writeHead(403).end();
        } else if (url.pathname === route) {
          send(
            engine === "seedvr2"
              ? { weights: ["seedvr2_ema_3b_fp8_e4m3fn.safetensors"] }
              : { engine, ready: true },
          );
        } else if (req.method === "PUT") {
          submissions++;
          for await (const _ of req) {
            // Drain the transfer before acknowledging it.
          }
          sent = url;
          res.writeHead(202).end();
        } else if (req.method === "DELETE") {
          res.writeHead(204).end();
        } else if (url.searchParams.get("result")) {
          res.setHeader("content-type", video ? "video/mp4" : "image/png");
          res.end(bytes);
        } else {
          send({ status: done ? "done" : "running" });
        }
      });
      await new Promise<void>((resolve) => worker.listen(0, "127.0.0.1", resolve));
      let studio: ChildProcess;
      async function stop() {
        if (!studio || studio.exitCode !== null || studio.signalCode !== null) return;
        const exited = new Promise((resolve) => studio.once("exit", resolve));
        studio.kill("SIGTERM");
        await exited;
      }
      t.after(async () => {
        await stop();
        await new Promise((resolve) => worker.close(resolve));
        fs.rmSync(scratch, { recursive: true, force: true });
      });
      async function start() {
        studio = fork(new URL("../index.ts", import.meta.url), {
          env: {
            ...process.env,
            HOST: "127.0.0.1",
            PORT: "0",
            STUDIO_DATA_DIR: scratch,
            STUDIO_WORKER_TOKEN: credential,
            STUDIO_WORKERS: JSON.stringify([
              {
                id: "standalone",
                url: "http://127.0.0.1:" + (worker.address() as AddressInfo).port,
                backend: engine,
                capabilities: ["upscale"],
              },
              ...(smart
                ? [
                    {
                      id: "radiance",
                      url: "http://127.0.0.1:" + (worker.address() as AddressInfo).port,
                      backend: "radiance",
                      capabilities: ["image"],
                    },
                  ]
                : []),
            ]),
          },
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        });
        const ready = await new Promise<{ url: string }>((resolve, reject) => {
          studio.once("message", (message) => resolve(message as { url: string }));
          studio.once("exit", (code) => reject(new Error("Studio exited " + code)));
        });
        return ready.url.replace("localhost", "127.0.0.1");
      }

      const base = await start();
      const status = await (
        await fetch(base + `/api/upscale/status?quality=fast&kind=${kind}`)
      ).json();
      assert.equal(status.ready, true);
      assert.deepEqual(status.engines, [engine]);
      const otherKind = video ? "image" : "video";
      assert.equal((await fetch(base + `/api/upscale/status?kind=${otherKind}`)).status, 503);
      if (engine !== "seedvr2") {
        const wrongEngine = await fetch(base + "/api/upscale", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            galleryItemId: "source",
            engine: video ? "kandinsky-image" : "flashvsr-plus",
          }),
        });
        assert.equal(wrongEngine.status, 400);
      }
      assert.equal(status.faceDetail.nodesInstalled, false);
      const profile = "custom:radiance-qwen-image";
      const input = smart
        ? {
            kind: "image",
            profileId: profile,
            model: profile,
            workflow: profile,
            seed: 7,
            prompt: "A lighthouse in fog",
            autoUpscale: { quality: "fast" },
          }
        : { galleryItemId: "source", quality: "fast", engine };
      const submit = () =>
        fetch(base + (smart ? "/api/generate" : "/api/upscale"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        });
      let result: { jobId: string };
      if (recorded) result = { jobId: recorded.parent.id };
      else if (!smart && engine === "seedvr2") {
        const responses = await Promise.all([submit(), submit()]);
        assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
        result = await responses.find((response) => response.ok)!.json();
      } else result = await (await submit()).json();
      assert.ok(result.jobId, JSON.stringify(result));
      let child: (Pick<QueueJob, "id"> & Partial<Pick<QueueJob, "operation">>) | undefined = {
        id: result.jobId,
      };
      if (smart) {
        for (let attempts = 0; attempts < 100; attempts++) {
          const { jobs } = (await (await fetch(base + "/api/queue")).json()) as {
            jobs: QueueJob[];
          };
          child = jobs?.find((item) => item.parentJobId === result.jobId);
          if (child) {
            assert.equal(jobs.find((item) => item.id === result.jobId)!.status, "completed");
            break;
          }
          await delay(25);
        }
        assert.equal(child?.operation, "upscale");
        if (recorded) assert.equal(child.id, recorded.child.id);
      }
      for (let attempts = 0; !sent && attempts < 100; attempts++) await delay(25);
      assert.ok(child);
      assert.equal(sent?.pathname, route + "/" + child.id);
      assert.equal(
        sent!.searchParams.get("model"),
        engine === "seedvr2" ? "seedvr2_ema_3b_fp8_e4m3fn.safetensors" : engine,
      );

      let studioUrl = base;
      if (deleting) {
        const deletion = await fetch(base + "/api/gallery/delete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids: [source.id] }),
        });
        assert.deepEqual((await deletion.json()).removed, [source.id]);
        done = true;
      } else {
        await stop();
        done = true;
        studioUrl = await start();
      }
      const terminal = deleting ? "cancelled" : "completed";
      const output = path.join(scratch, "media", "studio", "upscale-" + child.id + "." + ext);
      let job;
      for (let attempts = 0; attempts < 100; attempts++) {
        const { jobs } = (await (await fetch(studioUrl + "/api/queue")).json()) as {
          jobs: QueueJob[];
        };
        job = jobs?.find((item) => item.id === child.id);
        if (job?.status === terminal) break;
        await delay(25);
      }
      assert.equal(job?.status, terminal, JSON.stringify(job));
      assert.equal(submissions, 1);
      if (deleting) {
        const { items } = (await (await fetch(studioUrl + "/api/gallery")).json()) as {
          items: MediaItem[];
        };
        assert.equal(
          items.some((item) => item.id === source.id),
          false,
        );
        assert.equal(fs.existsSync(output), false);
        return;
      }
      if (smart) {
        const { jobs } = (await (await fetch(studioUrl + "/api/queue")).json()) as {
          jobs: QueueJob[];
        };
        assert.equal(jobs.filter((item) => item.parentJobId === result.jobId).length, 1);
      }
      assert.ok(job);
      assert.equal(job.items[0].url.includes("type=media"), true);
      if (!smart) {
        const { items } = (await (await fetch(studioUrl + "/api/gallery")).json()) as {
          items: MediaItem[];
        };
        assert.equal(items.find((item) => item.id === source.id)?.upscale?.engine, engine);
      }
      assert.ok(fs.existsSync(output));
    },
  );
}
