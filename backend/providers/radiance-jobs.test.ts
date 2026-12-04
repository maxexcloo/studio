/// <reference lib="es2024.promise" />

import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { Store as ActualStore } from "../domain/store.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "studio-radiance-jobs-"));
process.env.STUDIO_DATA_DIR = scratch;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const { jobs, setTerminalJob } = await import("../comfy/jobs.ts");
const { runRadianceJob, recoverRadianceJob, orderedRadianceReferences, stopRadianceImage } =
  await import("./radiance-jobs.ts");
const { createGenerationQueueAdapter: createAdapter } =
  await import("../domain/generation-adapter.ts");
const { GenerationQueue } = await import("../domain/queue.ts");
const { Store } = await import("../domain/store.ts");
const { workloadQueue } = await import("../domain/workload-queue.ts");
const { fakeKubernetes } = await import("../fixtures/fake-kubernetes.ts");
const { openDatabase } = await import("../persistence/runtime.ts");
const { RuntimeController, memoryStore } = await import("../runtime/controller.ts");
const { KubernetesEngine } = await import("../runtime/kubernetes.ts");
const { saveImportedWorkflow } = await import("../generation/custom-workflows.ts");
const { makePendingItems } = await import("../gallery/records.ts");
const { putGalleryItems, galleryItems, pageGallery, updateGalleryJob } =
  await import("../gallery/store.ts");
const { readImageMetadata } = await import("../gallery/image-metadata.ts");
const { mediaFile } = await import("../persistence/media-paths.ts");
const { recordGeneration } = await import("../domain/timings.ts");
const sharp = (await import("sharp")).default;
const { createGenerationSubmission } = await import("../generation/generation-routes.ts");
const { RadianceClient } = await import("./radiance.ts");
const { reloadWorkers } = await import("../runtime/workers.ts");
const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "blue" } })
  .png()
  .toBuffer();
type Client = NonNullable<NonNullable<Parameters<typeof runRadianceJob>[3]>["client"]>;
type AdapterOptions = Parameters<typeof createAdapter>[0];
type OptionalAdapterOptions = "accountForOwner" | "cancelPrompt";
type FixtureAdapter = Omit<AdapterOptions, OptionalAdapterOptions> &
  Partial<Pick<AdapterOptions, OptionalAdapterOptions>>;
const fixtureClient = (client: Partial<Client>) => client as Client;
const createGenerationQueueAdapter = (options: FixtureAdapter) =>
  createAdapter(options as AdapterOptions);

const records = new Map<string, Record<string, unknown>>();
const store = {
  job: () => undefined,
  providerRecord: (_owner: string, id: string) => structuredClone(records.get(id)),
  saveProviderRecord: (_owner: string, id: string, value: Record<string, unknown>) =>
    records.set(id, structuredClone(value)),
} as unknown as ActualStore;
const worker = { id: "radiance", url: "http://fixture.invalid" };

test("single-user submission prepares a generation on its only Radiance worker", async (t) => {
  const previous = process.env.STUDIO_WORKERS;
  process.env.STUDIO_WORKERS = JSON.stringify([
    { ...worker, backend: "radiance", capabilities: ["image"] },
  ]);
  reloadWorkers();
  t.after(() => {
    if (previous === undefined) delete process.env.STUDIO_WORKERS;
    else process.env.STUDIO_WORKERS = previous;
    reloadWorkers();
  });
  const { submitGeneration } = createGenerationSubmission({
    loadComfyContext: async (backend: string) => {
      assert.equal(backend, worker.id);
      throw new Error("Stopped before worker submission");
    },
    comfyDownMessage: (backend?: string, error?: string) => `${backend}: ${error}`,
  } as unknown as Parameters<typeof createGenerationSubmission>[0]);
  const result = await submitGeneration(
    {
      id: "radiance-only-submission",
      backend: worker.id,
      input: { kind: "image" },
    } as unknown as Parameters<typeof submitGeneration>[0],
    undefined,
  );
  assert.equal(result.payload.error, "radiance: Stopped before worker submission");
});
test("Radiance admits Smart Upscale only when the standalone worker can take it", async (t) => {
  const previous = process.env.STUDIO_WORKERS;
  t.after(() => {
    if (previous === undefined) delete process.env.STUDIO_WORKERS;
    else process.env.STUDIO_WORKERS = previous;
    reloadWorkers();
  });
  const generator = { ...worker, backend: "radiance", capabilities: ["image", "upscale"] };
  const profile = { id: "custom:radiance-job-fixture", kind: "image" };
  const { validateInput } = createGenerationSubmission({
    loadComfyContext: async () => assert.fail("Admission must not probe a parked generator"),
    mediaModels: async () => ({
      models: {
        profiles: [profile],
        workers: [{ id: worker.id, available: false, parked: true }],
      },
    }),
  } as unknown as Parameters<typeof createGenerationSubmission>[0]);
  const input = { profileId: profile.id, kind: "image", prompt: "A lighthouse" };
  const validate = (faceDetail: boolean) =>
    validateInput({ ...input, autoUpscale: { quality: "fast", faceDetail } }, undefined);
  process.env.STUDIO_WORKERS = JSON.stringify([generator]);
  reloadWorkers();
  assert.match((await validate(false)).payload.error as string, /needs a SeedVR2 worker/);
  process.env.STUDIO_WORKERS = JSON.stringify([
    generator,
    {
      id: "upscale",
      url: "http://upscale.fixture.invalid",
      backend: "seedvr2",
      capabilities: ["upscale"],
    },
  ]);
  reloadWorkers();
  assert.match((await validate(true)).payload.error as string, /Face Detail needs a ComfyUI/);
  assert.equal((await validate(false)).status, 200);
});

const bodyFor = (id: string) => ({
  workflow: "custom:radiance-job-fixture",
  model: "custom:radiance-job-fixture",
  profileId: "custom:radiance-job-fixture",
  prompt: "A lighthouse",
  seed: "7",
  width: 1024,
  height: 1024,
  count: 1,
  clientJobId: id,
  createdAt: new Date().toISOString(),
  startedAt: Date.now(),
  comfyBackend: "radiance",
});
const pending = (id: string, body: ReturnType<typeof bodyFor>) => {
  jobs.set(id, { status: "queued", comfyBackend: "radiance", startedAt: body.startedAt });
  putGalleryItems(makePendingItems(id, body));
};
saveImportedWorkflow({
  studio: {
    id: "radiance-job-fixture",
    kind: "image",
    defaults: { model: "krea-2-turbo-iq8r" },
    controls: Object.fromEntries(
      ["prompt", "seed", "width", "height", "count", "model"].map((input) => [
        input,
        { node: "1", input },
      ]),
    ),
  },
  graph: {
    1: {
      class_type: "RadianceImageGenerate",
      inputs: { model: "krea-2-turbo-iq8r", steps: 8, cfg: 1 },
    },
    2: { class_type: "SaveImage", inputs: { images: ["1", 0] } },
  },
});

test("Stop keeps Radiance images that arrive before the request closes", async () => {
  const id = "stop-accepted";
  const body = { ...bodyFor(id), count: 2 };
  pending(id, body);
  await runRadianceJob(id, body, worker, {
    store,
    client: fixtureClient({
      images: async () => {
        const outputs = [png, png];
        jobs.set(id, { ...jobs.get(id), status: "cancelling" });
        assert.equal(stopRadianceImage(id), true);
        return outputs;
      },
    }),
  });
  assert.equal(jobs.get(id)!.status, "done");
  const outputs = galleryItems({ jobId: id }).sort((left, right) => left.index! - right.index!);
  assert.deepEqual(
    outputs.map((output) => output.settings!.seed),
    ["7", "8"],
  );
  for (const output of outputs) {
    assert.equal(output.status, "done");
    assert.equal(output.settings!.profileId, body.profileId);
    const params = new URLSearchParams(output.url.split("?")[1]);
    const file = mediaFile(params.get("filename"), params.get("subfolder"));
    assert.ok(file);
    assert.match(
      readImageMetadata(fs.readFileSync(file))!.text.parameters,
      new RegExp(`Seed: ${output.settings!.seed}(,|$)`),
    );
  }
});

test("Stop disconnects a Radiance image request and holds its place until the worker is idle", async (t) => {
  const id = "stop-running-image";
  const body = { ...bodyFor(id), kind: "image" };
  const store = new Store(openDatabase(":memory:"));
  t.after(() => store.close());
  const session = store.createSession("").id;
  const job = store.enqueue("", session, body, "image", undefined, "worker:radiance", id);
  store.save({ ...job, status: "running", admittedAt: Date.now() });
  const next = store.enqueue("", session, body, "image", undefined, job.resource);
  pending(id, body);

  const started = Promise.withResolvers<void>();
  const disconnected = Promise.withResolvers<void>();
  const server = http.createServer((req, res) => {
    if (req.url !== "/v1/images/generations") {
      res.writeHead(404).end();
      return;
    }
    req.resume();
    res.once("close", disconnected.resolve);
    started.resolve();
  });
  server.listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, "listening");
  let idle = false;
  const client = new RadianceClient(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    undefined,
    "",
  );
  client.idle = async () => idle;
  const submitted: unknown[] = [];
  const queue = new GenerationQueue(
    store,
    createGenerationQueueAdapter({
      jobs,
      items: (job) => galleryItems({ jobId: job.id }),
      submitGeneration: async (job) => {
        submitted.push(job.id);
        return { status: 200, payload: {} };
      },
      cancelPrompt: async ({ id }) => {
        assert.equal(stopRadianceImage(id), true);
      },
      recover: (job) => recoverRadianceJob(job, store, client),
      settled: async (job) => {
        if (job.status === "cancelled") updateGalleryJob(job.id, { status: "cancelled" });
      },
    }),
  );
  const run = runRadianceJob(id, body, worker, { store, client });
  await started.promise;
  assert.equal(pageGallery({ query: { jobId: id } }).items![0].status, "pending");
  await queue.cancel("", id);
  await Promise.all([run, disconnected.promise]);
  await queue.tick();
  assert.equal(store.job("", id)!.status, "starting");
  assert.match(store.job("", id)!.reason!, /Waiting for Radiance to confirm/);
  assert.deepEqual(submitted, []);

  idle = true;
  await queue.tick();
  assert.equal(store.job("", id)!.status, "cancelled");
  assert.deepEqual(submitted, [next.id]);
  assert.deepEqual(pageGallery({ query: { jobId: id } }).items, []);
});

test("an image run records its queue wait, observed model load, sampling and save", async (t) => {
  const id = "timed-image";
  const body = { ...bodyFor(id), queuedAt: Date.now() - 5000 };
  pending(id, body);
  const log = t.mock.method(console, "log", () => {});
  let state = "loading";
  await runRadianceJob(id, body, worker, {
    store,
    client: fixtureClient({
      models: async () => [{ id: "krea-2-turbo-iq8r", state }],
      images: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        state = "resident";
        await new Promise((resolve) => setTimeout(resolve, 1200));
        return [png];
      },
    }),
  });
  const { timing } = galleryItems({ jobId: id })[0];
  assert.ok(timing!.queueMs! >= 4900);
  assert.ok(timing!.loadMs! >= 1000, "the model loaded before it sampled");
  assert.ok(timing!.samplingMs! > 0 && timing!.samplingMs! < timing!.runMs!);
  assert.equal(timing!.loadMs! + timing!.samplingMs!, timing!.runMs);
  for (const stage of ["setupMs", "saveMs"] as const)
    assert.ok(Number.isFinite(timing![stage]), stage);
  assert.equal(timing!.downloadMs, undefined, "an image has no separate download");
  const lines = log.mock.calls.map((call) => call.arguments[0]);
  const [line] = lines.filter((entry) => entry.includes("Radiance job timing "));
  assert.ok(line);
  const measured = JSON.parse(line.split("Radiance job timing ")[1]);
  assert.equal(measured.job, id);
  assert.equal(measured.model, "krea-2-turbo-iq8r");
  assert.equal(measured.initialModelState, "loading");
  assert.ok(measured.modelResidentAt >= measured.modelLoadingAt);
  assert.equal(measured.providerWaitMs, measured.modelResidentAt - measured.sentAt);
  assert.equal(measured.modelLoadMs, measured.modelResidentAt - measured.modelLoadingAt);
  assert.ok(measured.saveMs >= timing!.saveMs!);
  assert.equal(line.includes(body.prompt), false);
});

test("an image is saved even if the model timing lookup has not answered", async () => {
  const id = "image-without-model-timing";
  const body = bodyFor(id);
  pending(id, body);
  let signal;
  await runRadianceJob(id, body, worker, {
    store,
    client: fixtureClient({
      models: (reading) => {
        signal = reading;
        return new Promise(() => {});
      },
      images: async () => [png],
    }),
  });
  const [output] = galleryItems({ jobId: id });
  assert.equal(output.status, "done");
  assert.equal(output.timing!.loadMs, undefined);
  assert.equal(signal!.aborted, true);
});

test("a run ended by a forced Radiance restart keeps its ending when the dropped request fails", async () => {
  const id = "ended-by-restart";
  const body = bodyFor(id);
  pending(id, body);
  await runRadianceJob(id, body, worker, {
    store,
    client: fixtureClient({
      images: async () => {
        setTerminalJob(id, { status: "failed", error: "Its worker was restarted while it ran." });
        throw new Error("socket hang up");
      },
    }),
  });
  assert.equal(jobs.get(id)!.error, "Its worker was restarted while it ran.");
  assert.equal(galleryItems({ jobId: id })[0].failure, undefined);
});

test("an image shows estimated steps once its model is resident without polling during sampling", async () => {
  const id = "estimated-image";
  const body = bodyFor(id);
  pending(id, body);
  for (let index = 0; index < 3; index++)
    recordGeneration({
      body: { ...body, model: "krea-2-turbo-iq8r", steps: 8 },
      result: { runMs: 8000, stepMs: 1000, steps: 8, setupMs: 0, tailMs: 0 },
      radiance: true,
      warm: true,
    });
  let modelReads = 0;
  await runRadianceJob(id, body, worker, {
    store,
    client: fixtureClient({
      models: async () => {
        modelReads += 1;
        return [{ id: "krea-2-turbo-iq8r", state: "resident" }];
      },
      images: async () => {
        assert.equal(jobs.get(id)!.progress!.phase, "Waiting for Model");
        await new Promise((resolve) => setImmediate(resolve));
        const { value, max, steps, estimated, endsAt } = jobs.get(id)!.progress!;
        assert.ok(value! < max!);
        assert.equal(max, 8);
        assert.equal(steps, true);
        assert.equal(estimated, true);
        assert.ok(endsAt! > Date.now());
        return [png];
      },
    }),
  });
  assert.equal(modelReads, 1);
  assert.equal(jobs.get(id)!.status, "done");
});

test("a saved Radiance image journal can recover an older Smart Upscale request", async () => {
  const id = "recovered-smart-upscale";
  const body = { ...bodyFor(id), autoUpscale: { quality: "fast" } };
  pending(id, body);
  await runRadianceJob(id, bodyFor(id), worker, {
    store,
    client: fixtureClient({ images: async () => [png] }),
    pollMs: 1,
  });
  const saved = records.get(id);
  assert.equal((saved!.outputs as unknown[]).length, 1);
  records.set(id, { ...saved, body });
  jobs.delete(id);
  pending(id, body);
  await runRadianceJob(id, body, worker, { store, client: fixtureClient({}), recovered: true });
  const [output] = galleryItems({ jobId: id });
  assert.equal(output.status, "done");
  assert.equal(output.upscale, undefined);
});

test("a recorded video reconnects by exact ID and is deleted only after durable output publication", async (t) => {
  const id = "recover-video";
  const body = { ...bodyFor(id), kind: "video", frames: 192 };
  pending(id, body);
  records.set(id, {
    body,
    video: true,
    videoId: "video-fixture",
    values: {
      model: "minimax-h3-i8",
      prompt: body.prompt,
      width: 1344,
      height: 768,
      frames: 192,
      steps: 30,
      seed: 7,
    },
    outputs: [],
  });
  const calls: [string, string][] = [];
  const phases: NonNullable<ReturnType<typeof jobs.get>>["progress"][] = [];
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await runRadianceJob(id, body, worker, {
    store,
    recovered: true,
    pollMs: 1,
    client: fixtureClient({
      video: async (videoId) => {
        now += 1000;
        calls.push(["read", videoId]);
        if (jobs.get(id)!.progress) phases.push(jobs.get(id)!.progress);
        const sample = [
          { status: "queued" },
          { status: "in_progress", steps_done: 2, steps_total: 10, progress: 18 },
          { status: "in_progress", steps_done: 4, steps_total: 10, progress: 36 },
          { status: "in_progress", steps_done: 10, steps_total: 10, progress: 92 },
          { status: "completed" },
        ][calls.length - 1];
        return { id: videoId, ...sample };
      },
      videoContent: async (videoId) => {
        phases.push(jobs.get(id)!.progress);
        calls.push(["content", videoId]);
        return new Uint8Array([1, 2, 3]);
      },
      deleteVideo: async (videoId) => {
        assert.equal(galleryItems({ jobId: id })[0].status, "done");
        calls.push(["delete", videoId]);
      },
      createVideo: () => {
        throw new Error("must not resubmit");
      },
    }),
  });
  assert.deepEqual(calls, [
    ...Array.from({ length: 5 }, () => ["read", "video-fixture"]),
    ["content", "video-fixture"],
    ["delete", "video-fixture"],
  ]);
  assert.deepEqual(
    phases.map((entry) => [entry!.phase, entry!.value, entry!.max, entry!.steps]),
    [
      ["Waiting for Execution", 0, 0, false],
      ["Generating", 2, 10, true],
      ["Generating", 4, 10, true],
      ["Decoding", 92, 100, false],
      ["Saving", 0, 0, false],
    ],
  );
  assert.equal(typeof phases[2]!.endsAt, "number");
  assert.equal(jobs.get(id)!.status, "done");
  assert.equal(galleryItems({ jobId: id })[0].settings!.steps, 30);
});

test("FastH3 saves the effective schedule when the fixed steps were absent from the input", async () => {
  const id = "fast-video-steps";
  const body = { ...bodyFor(id), kind: "video", steps: undefined };
  pending(id, body);
  records.set(id, {
    body,
    video: true,
    videoId: id,
    values: { model: "fasth3-i8" },
    outputs: [],
  });
  await runRadianceJob(id, body, worker, {
    store,
    recovered: true,
    client: fixtureClient({
      video: async () => ({ id, status: "completed" }),
      videoContent: async () => new Uint8Array([1, 2, 3]),
      deleteVideo: async () => {},
    }),
  });
  assert.equal(galleryItems({ jobId: id })[0].settings!.steps, 8);
});

test("Stop saves a video that has already finished before deleting its provider ID", async () => {
  const id = "stop-video";
  const body = { ...bodyFor(id), kind: "video" };
  pending(id, body);
  records.set(id, {
    body,
    video: true,
    videoId: "stopped-video",
    values: { model: "minimax-h3-i8", prompt: "Waves", frames: 192, seed: 1 },
    outputs: [],
  });
  const calls: string[] = [];
  await runRadianceJob(id, body, worker, {
    store,
    recovered: true,
    pollMs: 1,
    client: fixtureClient({
      video: async (videoId) => {
        calls.push("read");
        if (calls.length === 2) {
          jobs.set(id, { ...jobs.get(id), status: "cancelling" });
          return { id: videoId, status: "completed" };
        }
        return { id: videoId, status: "in_progress", steps_done: 2, steps_total: 10 };
      },
      videoContent: async () => {
        calls.push("content");
        return new Uint8Array([1, 2, 3]);
      },
      deleteVideo: async () => {
        assert.equal(galleryItems({ jobId: id })[0].status, "done");
        calls.push("delete");
      },
    }),
  });
  assert.deepEqual(calls, ["read", "read", "content", "delete"]);
  assert.equal(jobs.get(id)!.status, "done");
  assert.equal(galleryItems({ jobId: id })[0].status, "done");
});

test("Stopping a Radiance video waits for idle after the accepted ID is deleted", async () => {
  const id = "stop-active-video";
  const body = { ...bodyFor(id), kind: "video" };
  pending(id, body);
  jobs.set(id, { ...jobs.get(id), status: "cancelling" });
  records.set(id, { body, video: true, videoId: id, values: {}, outputs: [] });
  let deleted = false;
  let idle = false;
  const checks: boolean[] = [];
  const client = fixtureClient({
    video: async () => {
      if (deleted)
        throw Object.assign(new Error("Radiance: no model holds the video"), { status: 404 });
      return { id, status: "in_progress" };
    },
    deleteVideo: async (videoId) => {
      assert.equal(videoId, id);
      assert.equal(deleted, false);
      deleted = true;
    },
    idle: async () => {
      checks.push(idle);
      return idle;
    },
  });
  const options = { store, recovered: true, pollMs: 1, client };
  await runRadianceJob(id, body, worker, options);
  assert.deepEqual(checks, [false]);
  assert.equal(jobs.has(id), false);
  assert.equal(records.get(id)!.videoId, id);

  idle = true;
  jobs.set(id, { status: "cancelling" });
  await runRadianceJob(id, body, worker, options);
  assert.deepEqual(checks, [false, true]);
  assert.equal(jobs.get(id)!.status, "cancelled");
});

test("a missing remote video fails explicitly without a replacement generation", async () => {
  const id = "missing-video";
  const body = { ...bodyFor(id), kind: "video" };
  pending(id, body);
  records.set(id, {
    body,
    video: true,
    videoId: "gone-video",
    values: {
      model: "minimax-h3-i8",
      prompt: "Waves",
      width: 1344,
      height: 768,
      frames: 192,
      seed: 1,
    },
    outputs: [],
  });
  await runRadianceJob(id, body, worker, {
    store,
    recovered: true,
    client: fixtureClient({
      video: async () => {
        throw Object.assign(new Error("Radiance: no video gone-video"), { status: 404 });
      },
      createVideo: () => {
        throw new Error("must not resubmit");
      },
    }),
  });
  assert.equal(jobs.get(id)!.status, "failed");
  assert.match(jobs.get(id)!.error as string, /no video/);
});

test("Radiance dropping its accepted video ID lets the same job resume once with its seed", async (t) => {
  const db = new Store(openDatabase(":memory:"));
  t.after(() => db.close());
  const id = "radiance-video-lost-by-worker";
  const body = { ...bodyFor(id), kind: "video" };
  const job = db.enqueue(
    "",
    db.createSession("").id,
    body,
    "video" as Parameters<ActualStore["enqueue"]>[3],
    undefined,
    "worker:radiance",
    id,
  );
  db.save({ ...job, status: "running", admittedAt: Date.now(), providerJobId: "lost-video" });
  pending(id, body);
  const record = { body, video: true, videoId: "lost-video", values: { seed: 412 }, outputs: [] };
  db.saveProviderRecord("", id, record);
  const failure = Object.assign(new Error("Radiance: no model holds /v1/videos/lost-video"), {
    status: 404,
  });
  const client = fixtureClient({
    video: async () => {
      throw failure;
    },
  });
  await runRadianceJob(id, body, worker, { store: db, client, recovered: true });
  assert.equal(db.providerRecord<{ videoId?: string }>("", id)!.videoId, undefined);
  assert.equal(jobs.has(id), false);

  let idle = false;
  const submitted: unknown[] = [];
  const queue = new GenerationQueue(
    db,
    createGenerationQueueAdapter({
      jobs,
      items: () => [],
      recover: (job) => recoverRadianceJob(job, db, fixtureClient({ idle: async () => idle })),
      submitGeneration: async (job) => {
        submitted.push([job.id, job.input.seed]);
        return { status: 200, payload: {} };
      },
    }),
  );
  await queue.tick();
  assert.deepEqual(submitted, []);
  idle = true;
  await queue.tick();
  assert.deepEqual(submitted, [[id, "412"]]);
  assert.equal(db.job("", id)!.retried, true);

  db.saveProviderRecord("", id, record);
  await runRadianceJob(id, body, worker, { store: db, client, recovered: true });
  assert.equal(jobs.get(id)!.status, "failed");
  assert.deepEqual(submitted, [[id, "412"]]);
});

test("a disconnected Radiance image resumes under the same ID and seed after idle", async (t) => {
  const store = new Store(openDatabase(":memory:"));
  t.after(() => store.close());
  const id = "image-worker-disconnected";
  const body = bodyFor(id);
  const job = store.enqueue(
    "",
    store.createSession("").id,
    body,
    "image",
    undefined,
    "worker:radiance",
    id,
  );
  store.save({
    ...job,
    status: "running",
    admittedAt: Date.now(),
    providerJobId: `radiance-${id}`,
  });
  pending(id, body);
  let idle = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/v1/images/generations") {
      req.socket.destroy();
      return;
    }
    const answer = req.url!.startsWith("/history?")
      ? { live: { cards: [{ busy: idle ? 0 : 1 }], models: [] } }
      : { data: [] };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(answer));
  });
  server.listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, "listening");
  const client = new RadianceClient(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    undefined,
    "",
  );
  await runRadianceJob(id, body, worker, { store, client });
  assert.equal(jobs.has(id), false);

  const submitted: unknown[] = [];
  const queue = new GenerationQueue(
    store,
    createGenerationQueueAdapter({
      jobs,
      items: () => [],
      recover: (job) => recoverRadianceJob(job, store, client),
      submitGeneration: async (job) => {
        submitted.push([job.id, job.input.seed]);
        return { status: 200, payload: {} };
      },
    }),
  );
  await queue.tick();
  assert.deepEqual(submitted, []);
  idle = true;
  await queue.tick();
  assert.deepEqual(submitted, [[id, body.seed]]);
  assert.equal(store.job("", id)!.retried, true);

  await runRadianceJob(id, body, worker, { store, client });
  await queue.tick();
  assert.equal(store.job("", id)!.status, "failed");
  assert.deepEqual(submitted, [[id, body.seed]]);
});

test("a restarted Studio resumes an interrupted Radiance image under the same ID after idle", async (t) => {
  const store = new Store(openDatabase(":memory:"));
  t.after(() => store.close());
  const session = store.createSession("").id;
  const interrupted = (id: string, cancelRequested?: boolean, video = false) => {
    const body = bodyFor(id);
    const job = store.enqueue("", session, body, "image", undefined, "worker:radiance", id);
    store.save({
      ...job,
      status: "running",
      providerJobId: `radiance-${id}`,
      cancelRequested,
      admittedAt: Date.now(),
    });
    store.saveProviderRecord("", id, { body, video, values: { seed: 0 }, outputs: [] });
    return job;
  };
  const image = interrupted("interrupted-image");
  const cancelled = interrupted("interrupted-cancellation", true);
  // A video still loading its model has no video ID yet, so it waits and runs again like an image.
  const video = interrupted("interrupted-video", false, true);
  const stale = interrupted("interrupted-long-ago");
  store.save({ ...store.job("", stale.id)!, admittedAt: Date.now() - 31 * 60_000 });
  let idle = false;
  const submitted: unknown[] = [];
  const adapter = createGenerationQueueAdapter({
    jobs,
    items: () => [],
    recover: (job) => recoverRadianceJob(job, store, fixtureClient({ idle: async () => idle })),
    submitGeneration: async (job) => {
      submitted.push(job.id);
      return { status: 200, payload: {} };
    },
  });
  const queue = new GenerationQueue(store, adapter);
  await queue.tick();
  assert.deepEqual(submitted, []);
  assert.equal(store.job("", image.id)!.status, "starting");
  assert.equal(store.job("", video.id)!.status, "starting");
  assert.equal(store.job("", stale.id)!.status, "starting");
  assert.equal(store.job("", stale.id)!.retried, undefined);
  assert.equal(store.job("", cancelled.id)!.cancelRequested, true);
  idle = true;
  await queue.tick();
  assert.ok((submitted as unknown[]).includes(image.id));
  assert.equal(store.job("", video.id)!.retried, true);
  assert.equal(store.job("", image.id)!.retried, true);
  assert.equal(store.job("", image.id)!.input.seed, "0");
  assert.equal(store.job("", cancelled.id)!.status, "cancelled");
  assert.equal(store.job("", stale.id)!.retried, true);

  await new GenerationQueue(store, adapter).tick();
  assert.equal(submitted.filter((id) => id === image.id).length, 1);
  assert.equal(store.job("", image.id)!.status, "failed");
  assert.equal(store.jobs("").length, 4);
});

test("Radiance journals a temporary LoRA host-memory refusal for recovery", async (t) => {
  const db = new Store(openDatabase(":memory:"));
  t.after(() => db.close());
  const owner = "";
  const session = db.createSession(owner).id;
  const refusal =
    "Radiance: loras: 7.73 GiB of memory is available, 0 B more is still to be allocated (the pinned host pools, the prefix cache's host tier, the checkpoint slots and the host activation arenas), and this wants 218.00 MiB with 8.00 GiB to spare (--host-headroom-mib)";
  const cases = [
    { id: "lora-host-pressure", message: refusal, status: 503 },
    { id: "lora-host-validation", message: refusal, status: 400 },
    {
      id: "lora-cgroup-pressure",
      message:
        "Radiance: loras: the memory cgroup at /sys/fs/cgroup leaves 9.03 GiB, 0 B more is still to be allocated, and this wants 1.11 GiB with 8.00 GiB to spare (--host-headroom-mib)",
      status: 503,
    },
    {
      id: "lora-not-compatible",
      message: "Radiance: loras: none of the adapters' modules is a module of this model",
      status: 400,
    },
  ];
  for (const { id, message, status } of cases) {
    const body = bodyFor(id);
    const job = db.enqueue(owner, session, body, "image", undefined, "worker:radiance", id);
    db.save({ ...job, status: "starting" });
    pending(id, body);
    await runRadianceJob(id, body, worker, {
      store: db,
      client: fixtureClient({
        models: async () => [],
        images: async () => {
          throw Object.assign(new Error(message), { status });
        },
      }),
    });
  }
  assert.match(db.job(owner, "lora-host-pressure")!.memoryRecovery || "", /pinned host pools/);
  assert.match(db.job(owner, "lora-host-validation")!.memoryRecovery || "", /pinned host pools/);
  assert.match(db.job(owner, "lora-cgroup-pressure")!.memoryRecovery || "", /memory cgroup/);
  assert.equal(db.job(owner, "lora-not-compatible")!.memoryRecovery, undefined);
});

test("a recorded Radiance pinning failure survives process loss and retries once after the old pod leaves", async (t) => {
  const filename = path.join(scratch, "memory-recovery.sqlite");
  const db = new Store(openDatabase(filename));
  const owner = "";
  const session = db.createSession(owner).id;
  const id = "pending-memory-recovery";
  const body = bodyFor(id);
  const resource = "worker:radiance";
  const original = db.enqueue(owner, session, body, "image", undefined, resource, id);
  db.save({ ...original, status: "starting" });
  const historical = db.enqueue(owner, session, body, "image", undefined, resource);
  const refusal = "Radiance: startup failed with out of memory (see the log)";
  db.save({ ...historical, status: "failed", reason: refusal });
  pending(id, body);
  const pinFailure = fixtureClient({
    models: async () => [],
    images: async () => {
      throw new Error(refusal);
    },
  });
  await runRadianceJob(id, body, worker, { store: db, client: pinFailure });
  assert.equal(db.job(owner, id)!.status, "starting");
  db.close();
  jobs.delete(id);

  const restored = new Store(openDatabase(filename));
  t.after(() => restored.close());
  const submitted: unknown[] = [];
  const queue = new GenerationQueue(
    restored,
    createGenerationQueueAdapter({
      jobs,
      items: (job) => galleryItems({ jobId: job.id }),
      recover: async (job) => recoverRadianceJob(job, restored),
      submitGeneration: async (job) => {
        submitted.push(job.id);
        return { status: 200, payload: {} };
      },
    }),
  );
  await queue.tick();
  assert.equal(restored.job(owner, id)!.reason, refusal);
  assert.deepEqual(
    restored.pendingMemoryRecoveries().map((job) => job.id),
    [id],
  );
  assert.deepEqual(submitted, []);

  const workload = {
    id: "radiance",
    label: "Radiance",
    backend: "radiance",
    kind: "image" as const,
    namespace: "radiance",
    deployment: "radiance",
    pool: "gpu",
    gpus: 2,
    url: worker.url,
  };
  const kube = fakeKubernetes([{ namespace: "radiance", name: "radiance", replicas: 1 }]);
  const engine = new KubernetesEngine(kube.request);
  const placement = memoryStore() as NonNullable<
    ConstructorParameters<typeof RuntimeController>[0]["store"]
  >;
  const controller = (sleep = async () => kube.tick()) => {
    const runtime = new RuntimeController({
      engine,
      store: placement,
      workloads: [workload],
      pools: { gpu: 2 },
      radianceIdle: async () => true,
      sleep,
    });
    runtime.useQueue(
      workloadQueue({
        queue,
        leases: new Map(),
        admitting: new Set(),
        workloads: (job) => [job.backend!],
      } as Parameters<typeof workloadQueue>[0]),
    );
    return runtime;
  };
  // Lose the process after it scales down, with its old pod still terminating.
  const waitingForPod = Promise.withResolvers<void>();
  const prior = controller(() => {
    waitingForPod.resolve();
    return new Promise(() => {});
  });
  await prior.restartWhenIdle();
  await waitingForPod.promise;
  const runtime = controller();
  assert.equal(placement.read()!.operations![0].status, "interrupted");
  await runtime.restartWhenIdle();
  assert.equal(restored.job(owner, id)!.replacementJobId, undefined);
  kube.tick();
  await runtime.reconcile();
  await runtime.settled;
  assert.deepEqual(kube.log, [
    "scale radiance/radiance 0",
    "gone radiance/radiance",
    "scale radiance/radiance 1",
  ]);
  const replacement = restored.job(owner, id)!.replacementJobId;
  assert.ok(replacement);
  assert.equal(restored.job(owner, replacement)!.retried, true);
  assert.equal(restored.job(owner, historical.id)!.replacementJobId, undefined);
  assert.deepEqual(restored.pendingMemoryRecoveries(), []);
  await controller().restartWhenIdle();
  assert.equal(kube.log.length, 3);

  await queue.tick();
  assert.deepEqual(submitted, [replacement]);
  const replacementBody = bodyFor(replacement);
  pending(replacement, replacementBody);
  await runRadianceJob(replacement, replacementBody, worker, {
    store: restored,
    client: pinFailure,
  });
  await queue.tick();
  assert.equal(restored.job(owner, replacement)!.status, "failed");
  assert.deepEqual(restored.pendingMemoryRecoveries(), []);
});

test("reference slot identity determines conditioning order after draft reorder", () => {
  saveImportedWorkflow({
    studio: {
      id: "ordered-refs",
      kind: "video",
      mediaInputs: [
        { id: "first", control: { node: "2", input: "image" } },
        { id: "last", control: { node: "3", input: "image" } },
      ],
    },
    graph: {
      1: { class_type: "RadianceVideoGenerate", inputs: {} },
      2: { class_type: "LoadImage", inputs: {} },
      3: { class_type: "LoadImage", inputs: {} },
    },
  });
  const refs = [
    { slot: "last", assetId: "b" },
    { slot: "first", assetId: "a" },
  ];
  assert.deepEqual(
    orderedRadianceReferences({ workflow: "custom:ordered-refs", referenceAssets: refs }),
    [refs[1], refs[0]],
  );
});
