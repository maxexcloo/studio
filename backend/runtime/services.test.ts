import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { ServicesStatus } from "../../shared/services.ts";
import { clusterDns, fakeKubernetes, serviceUrl } from "../fixtures/fake-kubernetes.ts";
import { RuntimeController, type Workload } from "./controller.ts";
import { KubernetesEngine } from "./kubernetes.ts";
import { createLocalText, createServicesObserver, parkedWorkers } from "./services.ts";

test("service health observes direct runtimes, shares a bounded cache and scopes waiting and addresses to the caller", async () => {
  const workload = (id: string, kind: Workload["kind"], url: string, label = id): Workload => ({
    id,
    label,
    kind,
    namespace: "gpu",
    deployment: id,
    pool: "gpu",
    gpus: 1,
    url,
  });
  const controller = new RuntimeController({
    engine: {
      // Everything runs; parked workloads have their own test.
      state: async () => ({ replicas: 1, ready: 1, pods: 1 }),
      scale: async () => {
        throw new Error("Service health never scales deployments");
      },
      logs: async () => [],
    },
    workloads: [
      workload("image", "image", "http://image.invalid"),
      {
        ...workload("text", "image", "http://text.invalid", "Direct Text"),
        capabilities: ["image", "text"],
        backend: "radiance",
      },
      { ...workload("gateway", "image", "http://gateway.invalid"), capabilities: ["text"] },
    ],
    pools: { gpu: 2 },
  });
  let time = 0;
  let textOffline = false;
  const calls: string[] = [];
  const observe = createServicesObserver({
    controller,
    environment: {
      STUDIO_ASSISTANT_URL: "http://gateway.invalid",
      STUDIO_RADIANCE_KEY: "fixture-key",
    },
    workers: () => [
      {
        id: "image-worker",
        name: "Image Worker",
        url: "http://image.invalid",
        capabilities: ["image"],
      },
      {
        id: "video-worker",
        name: "Video Worker",
        url: "http://video.invalid",
        capabilities: ["video"],
      },
    ],
    now: () => time,
    fetchImpl: async (input, options) => {
      const url = String(input);
      calls.push(url);
      assert.equal(options?.method, "GET");
      assert.equal(options?.redirect, "error");
      assert.ok(options?.signal instanceof AbortSignal);
      if (url === "http://image.invalid/system_stats")
        return Response.json({
          system: { comfyui_version: "fixture-version", secret: "never-return" },
          devices: [{ name: "Fixture GPU", vram_total: 100, vram_free: 40 }],
          privateJobs: ["foreign-job"],
        });
      if (url === "http://text.invalid/health") {
        assert.deepEqual(options?.headers, { Authorization: "Bearer fixture-key" });
        return new Response(null, { status: textOffline ? 503 : 200 });
      }
      if (url === "http://video.invalid/system_stats")
        throw new Error("connection refused with private details");
      throw new Error("Unexpected request");
    },
  });
  const admin = await observe({ allowed: ["image", "video", "text"], administrator: true });
  assert.equal(admin.services.image?.state, "healthy");
  assert.equal(admin.services.video?.state, "offline");
  assert.equal(admin.services.text?.state, "healthy");
  assert.equal(admin.services.image?.endpoints[0].device, "Fixture GPU");
  assert.equal(admin.services.image?.endpoints[0].memoryFree, 40);
  assert.deepEqual(admin.services.image?.endpoints[0].workloads, ["image"]);
  assert.equal(
    admin.services.text?.endpoints.find((endpoint) => endpoint.id === "text")?.label,
    "Direct Text",
  );
  assert.equal(
    admin.services.text?.endpoints.find((endpoint) => endpoint.id === "gateway")?.state,
    "unknown",
  );
  assert.equal(admin.runtime.configured, true);
  assert.match(admin.runtime.reason, /switches to ComfyUI only after an administrator approves/);
  assert.doesNotMatch(JSON.stringify(admin), /never-return|foreign-job|private details/);
  assert.equal(
    calls.some((url) => /gateway|models|containers/.test(url)),
    false,
  );
  const ownWaiting = await observe({ allowed: ["video"], waitingWorkers: ["video-worker"] });
  assert.deepEqual(Object.keys(ownWaiting.services), ["video"]);
  assert.equal(ownWaiting.services.video?.state, "waiting");
  assert.equal(ownWaiting.services.video?.endpoints[0].endpoint, undefined);
  const unrelated = await observe({ allowed: ["video"] });
  assert.equal(
    unrelated.services.video?.state,
    "offline",
    "one caller's pending work does not alter another caller's cached health",
  );
  assert.equal(calls.length, 3);
  time = 6000;
  textOffline = true;
  const stopped = await observe({ allowed: ["text"] });
  assert.equal(
    stopped.services.text?.state,
    "offline",
    "an endpoint without a direct health check does not conceal an observed offline text runtime",
  );
  assert.equal(calls.length, 4);
});

test("workloads stopped on purpose are parked; one Studio's placement should run is offline", async () => {
  const workload = (id: string, kind: Workload["kind"], url: string): Workload => ({
    id,
    label: id,
    kind,
    namespace: "gpu",
    deployment: id,
    pool: "gpu",
    gpus: 1,
    url,
  });
  const workloads = [
    workload("image", "image", "http://image.invalid"),
    workload("video", "video", "http://video.invalid"),
    workload("video-tp2", "video", "http://video.invalid"),
    { ...workload("text", "image", "http://text.invalid"), capabilities: ["text"] },
  ];
  // Only text was last placed by Studio, so its stop is drift; the media were parked.
  const controller = new RuntimeController({
    engine: {
      state: async () => ({ replicas: 0, ready: 0, pods: 0 }),
      scale: async () => {},
      logs: async () => [],
    },
    workloads,
    pools: { gpu: 2 },
    store: { read: () => ({ desired: ["text"], operations: [] }), write: () => {} },
  });
  const probed: string[] = [];
  const workers = [
    { id: "image-worker", name: "Image", url: "http://image.invalid", capabilities: ["image"] },
    { id: "video-worker", name: "Video", url: "http://video.invalid", capabilities: ["video"] },
  ];
  const observe = createServicesObserver({
    controller,
    workers: () => workers,
    environment: {},
    fetchImpl: async (input) => {
      probed.push(String(input));
      throw new Error("connection refused");
    },
  });
  const status = await observe({ allowed: ["image", "video", "text"] });
  assert.equal(status.services.image?.state, "parked");
  assert.equal(status.services.video?.state, "parked");
  assert.deepEqual(status.services.video?.endpoints[0].workloads, ["video", "video-tp2"]);
  assert.equal(status.services.text?.state, "offline");
  assert.deepEqual(probed, ["http://text.invalid/health"], "a parked worker is not probed");
  assert.deepEqual(
    [...(await parkedWorkers(controller, workers))],
    ["image-worker", "video-worker"],
  );
  const phases = (await controller.observe()).workloads.map(({ id, phase }) => [id, phase]);
  assert.deepEqual(Object.fromEntries(phases), {
    image: "parked",
    video: "parked",
    "video-tp2": "parked",
    text: "down",
  });
  await assert.rejects(controller.acquire("image"), /Waiting for image — approve its placement/);
  await assert.rejects(controller.acquire("text"), /text stopped outside Studio/);
  assert.deepEqual(
    [...(await parkedWorkers(controller, workers))],
    ["image-worker", "video-worker"],
  );
});

test("timeouts, authentication failures and non-worker responses never advertise a healthy runtime", async () => {
  for (const outcome of ["timeout", "auth", "html"]) {
    const observe = createServicesObserver({
      workers: () => [
        { id: "image", name: "Image", url: "http://worker.invalid", capabilities: ["image"] },
      ],
      environment: {},
      fetchImpl: async () => {
        if (outcome === "timeout") throw new DOMException("timeout", "TimeoutError");
        return new Response(outcome === "html" ? "<html>not ComfyUI</html>" : null, {
          status: outcome === "auth" ? 401 : 200,
        });
      },
    });
    const result = await observe({ allowed: ["image", "text"] });
    assert.equal(result.services.image?.state, "unknown");
    assert.equal(result.services.text?.state, "unknown");
    assert.equal(result.services.text?.endpoints.length, 0);
  }
});

test(
  "HTTP service observation applies ordinary account feature gates and hides direct addresses",
  { timeout: 15_000 },
  async (context) => {
    const directory = mkdtempSync(join(tmpdir(), "studio-service-http-"));
    let healthCalls = 0;
    const worker = createServer((request, response) => {
      assert.equal(request.method, "GET");
      assert.equal(request.url, "/health");
      healthCalls++;
      response.end("ready");
    });
    worker.listen(0, "127.0.0.1");
    await once(worker, "listening");
    const workerUrl = `http://127.0.0.1:${(worker.address() as AddressInfo).port}`;
    // A running workload serving text is not parked, so its health is probed as usual.
    const kube = fakeKubernetes([
      {
        namespace: "text",
        name: "text",
        replicas: 1,
        workload: {
          kind: "image",
          pool: "gpu",
          gpus: 1,
          url: workerUrl,
          annotations: { "studio.excloo.dev/capabilities": "image,text" },
        },
      },
    ]);
    const kubernetes = createServer(kube.handle);
    kubernetes.listen(0, "127.0.0.1");
    await once(kubernetes, "listening");
    const server = fork(fileURLToPath(new URL("../index.ts", import.meta.url)), [], {
      execArgv: [...process.execArgv, ...clusterDns],
      env: {
        PATH: process.env.PATH,
        PORT: "0",
        HOST: "127.0.0.1",
        STUDIO_ENV_FILE: "/dev/null",
        STUDIO_DATA_DIR: join(directory, "data"),
        STUDIO_ASSISTANT_DASHBOARD_URL: "https://gateway.example.test",
        STUDIO_CLIPROXYAPI_DASHBOARD_URL: "https://proxy.example.test/management.html",
        STUDIO_KUBERNETES_GPUS: JSON.stringify({ gpu: 1 }),
        STUDIO_KUBERNETES_NAMESPACES: "text",
        STUDIO_KUBERNETES_URL: `http://127.0.0.1:${(kubernetes.address() as AddressInfo).port}`,
        STUDIO_LOCAL_TEXT_MODEL: "local/auto",
        STUDIO_WORKERS: "[]",
        STUDIO_IMAGE_SEARCH: "0",
        STUDIO_MULTI_USER: "1",
      },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let startupErrors = "";
    server.stderr?.on("data", (chunk) => {
      startupErrors += String(chunk);
    });
    context.after(async () => {
      const stopped = server.exitCode === null ? once(server, "exit") : undefined;
      server.kill("SIGTERM");
      await stopped;
      for (const server of [worker, kubernetes]) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      rmSync(directory, { recursive: true, force: true });
    });
    const [ready] = await Promise.race([
      once(server, "message"),
      once(server, "exit").then(() => {
        throw new Error(`Service fixture failed before readiness: ${startupErrors}`);
      }),
    ]);
    const base = String(ready.url).replace("localhost", "127.0.0.1");
    let cookie = "";
    async function api(route: string, method = "GET", body?: unknown): Promise<any> {
      const response = await fetch(base + route, {
        method,
        headers: { "content-type": "application/json", cookie },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert.equal(response.ok, true, `${route}: ${response.status}`);
      const next = response.headers
        .getSetCookie()
        .find((value) => value.startsWith("studio_account="));
      if (next) cookie = next.split(";")[0];
      return response.json();
    }
    await api("/api/accounts/bootstrap", "POST", {
      username: "administrator",
      password: "fixture administrator password",
    });
    const administratorCookie = cookie;
    const admin: ServicesStatus = await api("/api/services/status");
    assert.equal(admin.services.text?.state, "healthy");
    assert.equal(admin.services.image?.state, "unknown", "no image worker is configured");
    assert.equal(
      admin.services.text?.endpoints[0].endpoint,
      `${serviceUrl("text", "text", workerUrl)}/health`,
    );
    assert.equal(admin.runtime.configured, true);
    assert.deepEqual(await api("/api/providers/text-credits"), {
      dashboards: [
        { label: "Bifrost", dashboardUrl: "https://gateway.example.test/" },
        { label: "CLIProxyAPI", dashboardUrl: "https://proxy.example.test/management.html" },
      ],
      providers: [],
    });
    cookie = administratorCookie;
    await api("/api/accounts/profiles", "POST", { id: "observer", name: "Observer" });
    await api("/api/accounts/users", "POST", {
      username: "observer",
      password: "fixture observer password",
      accessProfileId: "observer",
    });
    cookie = "";
    await api("/api/accounts/sign-in", "POST", {
      username: "observer",
      password: "fixture observer password",
    });
    const observed: ServicesStatus = await api("/api/services/status");
    assert.deepEqual(Object.keys(observed.services).sort(), Object.keys(admin.services).sort());
    assert.equal(observed.services.text?.state, "healthy");
    assert.equal(observed.services.text?.endpoints[0].endpoint, undefined);
    const credits = await fetch(base + "/api/providers/text-credits", { headers: { cookie } });
    assert.equal(credits.status, 403);
    await credits.body?.cancel();
    assert.equal(
      healthCalls,
      1,
      "account filtering and cached observations do not introduce additional health requests",
    );
  },
);

test("the local text route follows the running workloads serving text, briefly cached", async () => {
  const text = (id: string, vision?: boolean): Workload => ({
    id,
    label: id,
    kind: "image",
    capabilities: ["image", "text"],
    namespace: "text",
    deployment: id,
    pool: "gpu",
    gpus: 1,
    url: `http://${id}.invalid:8000`,
    model: "local/auto",
    ...(vision ? { vision } : {}),
  });
  const kube = fakeKubernetes([
    { namespace: "text", name: "radiance" },
    { namespace: "text", name: "maya" },
  ]);
  const controller = new RuntimeController({
    engine: new KubernetesEngine(kube.request),
    workloads: [text("radiance", true), text("maya")],
    pools: { gpu: 2 },
  });
  let time = 0;
  const local = createLocalText({ controller, now: () => time });
  const scale = (name: string, replicas: number) =>
    kube.request("PATCH", `/apis/apps/v1/namespaces/text/deployments/${name}/scale`, {
      spec: { replicas },
    });

  assert.equal(await local(), null, "nothing running takes no local route");
  await scale("radiance", 1);
  assert.equal(await local(), null, "the answer is cached");
  time += 30_000;
  assert.deepEqual(await local(), { model: "local/auto", vision: true });
  await scale("maya", 1);
  time += 30_000;
  assert.deepEqual(
    await local(),
    { model: "local/auto", vision: false },
    "a text-only one may answer",
  );
  kube.denied.add("text");
  time += 30_000;
  assert.equal(await local(), null, "an unreadable cluster takes no local route");
});

test("administrators get each worker's work and loaded model; a mixed worker is asked once", async () => {
  const calls: string[] = [];
  const observe = createServicesObserver({
    workers: () => [
      {
        id: "pool",
        name: "Pool Worker",
        url: "http://pool.invalid",
        capabilities: ["image", "video"],
      },
    ],
    fetchImpl: async (input) => {
      calls.push(String(input));
      return Response.json({
        system: {},
        devices: [{ name: "GPU", vram_total: 100, vram_free: 40 }],
      });
    },
  });
  const loads = new Map([
    ["pool", { busy: true, current: "job-1", queued: 2, model: "image:flux", freeAt: 5000 }],
  ]);
  const admin = await observe({ allowed: ["image", "video"], administrator: true, loads });
  assert.deepEqual(calls, ["http://pool.invalid/system_stats"]);
  assert.deepEqual(admin.workers, [
    {
      id: "pool",
      label: "Pool Worker",
      capabilities: ["image", "video"],
      state: "healthy",
      reason: "The direct media worker is ready.",
      currentJob: "job-1",
      queued: 2,
      loadedModel: "image:flux",
      memoryTotal: 100,
      memoryFree: 40,
      freeAt: 5000,
    },
  ]);
  const member = await observe({ allowed: ["image", "video"], loads });
  assert.equal(member.workers, undefined);
});
