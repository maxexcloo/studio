import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import sharp from "sharp";

import { createCloudQueueAdapter } from "../domain/cloud-adapter.ts";
import { GenerationQueue, type QueueAdapter, routeAdapters } from "../domain/queue.ts";
import { Store } from "../domain/store.ts";
import { openDatabase } from "../persistence/runtime.ts";
import { CliProxyMedia, type CloudRequest } from "./cliproxy.ts";
import { providerMediaWriter } from "./media.ts";
import { studioCloudProfiles } from "./profiles.ts";
const { writeBytesFileAsync } = await import(new URL("../json-store.js", import.meta.url).href);
const { withPngText } = await import(new URL("../png-text.js", import.meta.url).href);

const image = await sharp({ create: { width: 8, height: 4, channels: 3, background: "white" } })
  .png()
  .toBuffer();
const input: CloudRequest = {
  kind: "image",
  model: "grok-imagine-image-2.0",
  prompt: "A white bird",
  width: 1024,
  height: 512,
  duration: 6,
  resolution: "1k",
  count: 1,
};

test("Grok 1.5 admission limits starts while accepted videos and local jobs run independently", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  const store = new Store(openDatabase(":memory:"));
  const remote = fixture();
  const adapter = createCloudQueueAdapter({
    store,
    provider: remote.provider,
    resolve: async (job) => ({
      ...input,
      kind: "video",
      model: String(job.input.model || "grok-imagine-video-1.5"),
    }),
    saveMedia: async () => {
      throw new Error("Unexpected save");
    },
    saveGallery: async () => {},
  });
  const local: string[] = [];
  const queue = new GenerationQueue(store, {
    ...adapter,
    submit: async (job) => {
      if (job.resource.startsWith("worker:")) {
        local.push(job.id);
        return { status: "running" };
      }
      return adapter.submit(job);
    },
  });
  const session = store.createSession("alice");
  const videos = Array.from({ length: 3 }, () =>
    store.enqueue(
      "alice",
      session.id,
      { kind: "video" },
      "animate",
      undefined,
      "provider:cliproxyapi",
    ),
  );
  const other = store.enqueue(
    "alice",
    session.id,
    { kind: "video", model: "grok-imagine-video" },
    "animate",
    undefined,
    "provider:cliproxyapi",
  );
  const gpu = store.enqueue("alice", session.id, {}, "image", undefined, "worker:primary");
  const tick = queue.tick();
  try {
    await setImmediate();
    assert.equal(
      remote.calls.filter((call) => call.body?.model === "grok-imagine-video-1.5").length,
      2,
    );
    assert.equal(store.job("alice", other.id)?.status, "running");
    assert.deepEqual(local, [gpu.id]);
    assert.equal(store.job("alice", videos[0].id)?.status, "running");
    assert.equal(store.job("alice", videos[1].id)?.status, "running");
    t.mock.timers.tick(1000);
    await tick;
    assert.equal(
      remote.calls.filter((call) => call.body?.model === "grok-imagine-video-1.5").length,
      3,
    );
  } finally {
    t.mock.timers.tick(1000);
    await tick;
    queue.stop();
    store.close();
  }
});

test("Stop during Grok rate admission prevents its POST and preserves accepted videos", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  const store = new Store(openDatabase(":memory:"));
  const remote = fixture();
  const adapter = createCloudQueueAdapter({
    store,
    provider: remote.provider,
    resolve: async () => ({ ...input, kind: "video", model: "grok-imagine-video-1.5" }),
    saveMedia: async () => {
      throw new Error("Unexpected save");
    },
    saveGallery: async () => {},
  });
  const queue = new GenerationQueue(store, adapter);
  const session = store.createSession("alice");
  const videos = Array.from({ length: 3 }, () =>
    store.enqueue(
      "alice",
      session.id,
      { kind: "video" },
      "animate",
      undefined,
      "provider:cliproxyapi",
    ),
  );
  const tick = queue.tick();
  try {
    await setImmediate();
    await queue.cancel("alice", videos[2].id);
    t.mock.timers.tick(1000);
    await tick;
    assert.equal(remote.calls.filter((call) => call.path === "/v1/videos/generations").length, 2);
    assert.equal(store.job("alice", videos[2].id)?.status, "cancelled");
    assert.equal(store.job("alice", videos[0].id)?.status, "running");
    assert.equal(store.job("alice", videos[1].id)?.status, "running");
  } finally {
    t.mock.timers.tick(1000);
    await tick;
    queue.stop();
    store.close();
  }
});

function fixture() {
  const calls: { path: string; body?: Record<string, unknown>; authenticated: boolean }[] = [];
  let completed = false;
  let failImages = false;
  let rejectedImages = false;
  let rejectedVideos = false;
  const fetchImpl: typeof fetch = async (request, init) => {
    const url = String(request);
    const headers = new Headers(init?.headers);
    const route = new URL(url).pathname;
    calls.push({
      path: route,
      authenticated: headers.has("Authorization"),
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
    });
    if (url.startsWith("https://media.test/"))
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        headers: { "content-type": "video/mp4" },
      });
    if (route === "/v1/models")
      return Response.json({ data: [{ id: input.model }, { id: "grok-imagine-video-1.5" }] });
    if (route === "/v1/images/generations" || route === "/v1/images/edits") {
      if (failImages) throw new TypeError("Fixture connection lost after submission.");
      if (rejectedImages) return Response.json({ error: "Rate limited" }, { status: 429 });
      return Response.json({ data: [{ b64_json: image.toString("base64") }] });
    }
    if (route === "/v1/videos/generations")
      return rejectedVideos
        ? Response.json({ error: "Quota exhausted" }, { status: 429 })
        : Response.json({ request_id: "provider-video-7" });
    if (route === "/v1/videos/provider-video-7")
      return Response.json(
        completed
          ? { status: "completed", video: { url: "https://media.test/video.mp4" } }
          : { status: "pending" },
      );
    throw new Error(`Unexpected fixture endpoint ${route}`);
  };
  return {
    calls,
    provider: new CliProxyMedia("https://proxy.test", "fixture-value", fetchImpl),
    complete: () => {
      completed = true;
    },
    failImages: () => {
      failImages = true;
    },
    recoverImages: () => {
      failImages = false;
    },
    rejectImages: (value: boolean) => {
      rejectedImages = value;
    },
    rejectVideos: (value: boolean) => {
      rejectedVideos = value;
    },
  };
}

test("direct image refinement uses advertised provider model and saves real owned media", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "studio-provider-"));
  const store = new Store(openDatabase(path.join(directory, "studio.sqlite")));
  const remote = fixture();
  const published: string[] = [];
  try {
    const session = store.createSession("alice");
    const job = store.enqueue("alice", session.id, {}, "refine", undefined, "provider:cliproxyapi");
    const adapter = createCloudQueueAdapter({
      store,
      provider: remote.provider,
      resolve: async () => ({
        ...input,
        reference: image,
        model: await remote.provider.select("image", input.model),
      }),
      saveMedia: providerMediaWriter(
        path.join(directory, "media"),
        (owner) => owner,
        writeBytesFileAsync,
        withPngText,
      ),
      saveGallery: async (_job, outputs) => {
        published.push(String(outputs[0].url));
      },
    });
    await new GenerationQueue(store, adapter).tick();
    const completed = store.job("alice", job.id)!;
    assert.equal(completed.status, "completed");
    assert.equal(completed.outputs[0].providerModel, input.model);
    assert.equal(completed.outputs[0].width, 8);
    assert.equal(published.length, 1);
    assert.deepEqual(
      await sharp(
        readFileSync(path.join(directory, "media", "alice", String(completed.outputs[0].filename))),
      )
        .raw()
        .toBuffer(),
      await sharp(image).raw().toBuffer(),
    );
    const request = remote.calls.find((call) => call.path === "/v1/images/edits")!;
    assert.equal(request.body?.aspect_ratio, "2:1");
    assert.equal(request.body?.size, undefined);
    assert.equal((request.body!.image as { type: string }).type, "image_url");
    assert.equal(store.providerRecord("bob", job.id), undefined);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Grok Imagine Image 2.0 sends its chosen resolution and quality", async () => {
  const remote = fixture();
  const node = { class_type: "GrokMedia", inputs: { model: "grok-imagine-image-2.0" } };
  const cloud = studioCloudProfiles({
    provider: remote.provider,
    workflows: () => [
      { profileId: "custom:grok", name: "Grok", kind: "image", graph: { 1: node }, defaults: {} },
    ],
    buildProfile: (profile) => profile,
    accountForOwner: () => null,
    mayUseProfile: () => true,
    reference: async () => image,
    composePrompt: (_mode, prompt) => prompt,
  });
  const landscape = { profileId: "custom:grok", prompt: "A white bird", width: 1280, height: 720 };
  const resolved = (extra: Record<string, unknown>) =>
    cloud.resolve({ ownerId: "", input: { ...landscape, ...extra } });

  const fallback = await resolved({
    loras: [
      { name: "unused", strength: 0 },
      { name: "disabled", enabled: false },
    ],
  });
  assert.deepEqual([fallback.resolution, fallback.quality], ["1k", undefined]);
  await assert.rejects(
    resolved({ loras: [{ name: "grain", strength: 0.5 }] }),
    /does not support LoRAs/,
  );
  await remote.provider.image(
    await resolved({ resolution: "2k", quality: "medium" }),
    AbortSignal.timeout(1000),
  );
  const body = remote.calls.find((call) => call.path === "/v1/images/generations")!.body!;
  assert.deepEqual([body.aspect_ratio, body.resolution, body.quality], ["16:9", "2k", "medium"]);
  await assert.rejects(resolved({ quality: "high" }), /supports auto, low, medium quality/);
});

test("confirmed provider refusal can be retried with a distinct durable generation ID", async () => {
  const store = new Store(openDatabase(":memory:"));
  const remote = fixture();
  remote.rejectImages(true);
  try {
    const session = store.createSession("alice");
    const job = store.enqueue("alice", session.id, {}, "image", undefined, "provider:cliproxyapi");
    const adapter = createCloudQueueAdapter({
      store,
      provider: remote.provider,
      resolve: async () => input,
      saveMedia: async () => ({ url: "/fixture-image" }),
      saveGallery: async () => {},
    });
    const queue = new GenerationQueue(store, adapter);
    await queue.tick();
    assert.equal(store.job("alice", job.id)?.status, "failed");
    const retry = queue.retry("alice", job.id)!;
    assert.notEqual(retry.id, job.id);
    remote.rejectImages(false);
    await queue.tick();
    assert.equal(store.job("alice", retry.id)?.status, "completed");
  } finally {
    store.close();
  }
});

test("async video resumes its persisted provider ID after restart without another POST", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "studio-provider-"));
  const filename = path.join(directory, "studio.sqlite");
  let store = new Store(openDatabase(filename));
  const remote = fixture();
  const options = () => ({
    store,
    provider: remote.provider,
    resolve: async () => ({
      ...input,
      kind: "video" as const,
      model: await remote.provider.select("video", "grok-imagine-video-1.5"),
      resolution: "720p",
    }),
    saveMedia: providerMediaWriter(
      path.join(directory, "media"),
      (owner: string) => owner,
      writeBytesFileAsync,
      withPngText,
    ),
    saveGallery: async () => {},
  });
  try {
    const session = store.createSession("alice");
    const job = store.enqueue(
      "alice",
      session.id,
      {},
      "animate",
      undefined,
      "provider:cliproxyapi",
    );
    await new GenerationQueue(store, createCloudQueueAdapter(options())).tick();
    assert.equal(store.job("alice", job.id)?.providerJobId, "provider-video-7");
    store.close();
    store = new Store(openDatabase(filename));
    remote.complete();
    await new GenerationQueue(store, createCloudQueueAdapter(options())).tick();
    assert.equal(store.job("alice", job.id)?.status, "completed");
    assert.equal(remote.calls.filter((call) => call.path === "/v1/videos/generations").length, 1);
    assert.equal(remote.calls.find((call) => call.path === "/video.mp4")?.authenticated, false);
    assert.deepEqual(
      readFileSync(
        path.join(
          directory,
          "media",
          "alice",
          String(store.job("alice", job.id)!.outputs[0].filename),
        ),
      ),
      Buffer.from([1, 2, 3, 4]),
    );
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a lost synchronous response fails without resubmitting", async () => {
  const store = new Store(openDatabase(":memory:"));
  const remote = fixture();
  remote.failImages();
  try {
    const session = store.createSession("alice");
    const job = store.enqueue("alice", session.id, {}, "image", undefined, "provider:cliproxyapi");
    const options = {
      store,
      provider: remote.provider,
      resolve: async () => input,
      saveMedia: async () => ({ url: "/unreached" }),
      saveGallery: async () => {},
    };
    await new GenerationQueue(store, createCloudQueueAdapter(options)).tick();
    const restarted = new GenerationQueue(store, createCloudQueueAdapter(options));
    await restarted.tick();
    assert.equal(remote.calls.filter((call) => call.path === "/v1/images/generations").length, 1);
    remote.recoverImages();
    const independent = store.enqueue(
      "alice",
      session.id,
      {},
      "image",
      undefined,
      "provider:cliproxyapi",
    );
    assert.notEqual(independent.resource, job.resource);
    await restarted.tick();
    assert.equal(store.job("alice", independent.id)?.status, "completed");
    assert.equal(remote.calls.filter((call) => call.path === "/v1/images/generations").length, 2);
    assert.equal(store.job("alice", job.id)?.status, "failed");
    assert.match(String(store.job("alice", job.id)?.reason), /lost the provider's response/);
  } finally {
    store.close();
  }
});

test("Stop ends an accepted cloud video at once and saves nothing it finishes", async () => {
  const store = new Store(openDatabase(":memory:"));
  const remote = fixture();
  const saved: string[] = [];
  const published: string[] = [];
  try {
    const session = store.createSession("alice");
    const job = store.enqueue(
      "alice",
      session.id,
      {},
      "animate",
      undefined,
      "provider:cliproxyapi",
    );
    const queue = new GenerationQueue(
      store,
      createCloudQueueAdapter({
        store,
        provider: remote.provider,
        resolve: async () => ({ ...input, kind: "video", model: "grok-imagine-video-1.5" }),
        saveMedia: async (_job, _index, bytes) => {
          assert.deepEqual(bytes, new Uint8Array([1, 2, 3, 4]));
          saved.push(job.id);
          return { url: "/fixture-video" };
        },
        saveGallery: async (_job, outputs) => {
          published.push(String(outputs[0].url));
        },
      }),
    );
    await queue.tick();
    await queue.cancel("alice", job.id);
    assert.equal(store.job("alice", job.id)?.status, "cancelled");
    remote.complete();
    await queue.tick();
    assert.equal(store.job("alice", job.id)?.status, "cancelled");
    assert.deepEqual(saved, []);
    assert.deepEqual(published, []);
    assert.equal(remote.calls.filter((call) => call.path === "/v1/videos/generations").length, 1);
  } finally {
    store.close();
  }
});

test("Stop saves an in-flight cloud image and skips further unsubmitted images", async () => {
  const store = new Store(openDatabase(":memory:"));
  let requested!: () => void;
  let respond!: () => void;
  const started = new Promise<void>((resolve) => {
    requested = resolve;
  });
  const response = new Promise<void>((resolve) => {
    respond = resolve;
  });
  let calls = 0;
  let published = 0;
  const provider = new CliProxyMedia("https://proxy.test", "fixture-value", async (_url, init) => {
    if (init?.method !== "POST") return Response.json({ data: [{ id: input.model }] });
    calls++;
    requested();
    await response;
    assert.equal(init.signal?.aborted, false);
    return Response.json({ data: [{ b64_json: image.toString("base64") }] });
  });
  try {
    const session = store.createSession("alice");
    const job = store.enqueue("alice", session.id, {}, "image", undefined, "provider:cliproxyapi");
    const queue = new GenerationQueue(
      store,
      createCloudQueueAdapter({
        store,
        provider,
        resolve: async () => ({ ...input, count: 2 }),
        saveMedia: async () => ({ url: "/fixture-image" }),
        saveGallery: async () => {
          published++;
        },
      }),
    );
    const submission = queue.tick();
    await started;
    await queue.cancel("alice", job.id);
    respond();
    await submission;
    assert.equal(store.job("alice", job.id)?.status, "completed");
    assert.equal(store.job("alice", job.id)?.outputs.length, 1);
    assert.equal(calls, 1);
    assert.equal(published, 1);
  } finally {
    respond();
    store.close();
  }
});

test("animating an image sends it as the first frame, shaped by the image, within provider limits", async () => {
  const store = new Store(openDatabase(":memory:"));
  // A portrait JPEG phone photo, stored landscape with an EXIF rotation.
  const photo = await sharp({
    create: { width: 1000, height: 600, channels: 3, background: "blue" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const remote = fixture();
  const node = {
    class_type: "GrokMedia",
    inputs: { model: "grok-imagine-video-1.5", width: 1280, height: 720 },
  };
  const cloud = studioCloudProfiles({
    provider: remote.provider,
    workflows: () => [
      {
        profileId: "custom:grok-video",
        name: "Grok Imagine Video 1.5",
        kind: "video",
        graph: { 1: node },
        defaults: { duration: 8 },
        imageModes: { generate: { graph: { 1: node } }, reference: { graph: { 1: node } } },
      },
    ],
    buildProfile: (profile) => profile,
    accountForOwner: () => null,
    mayUseProfile: () => true,
    reference: async () => photo,
    composePrompt: (_mode, prompt) => prompt,
  });
  const animate = {
    profileId: "custom:grok-video",
    prompt: "The waves roll in",
    referenceAssets: [{ assetId: "photo", slot: "image" }],
  };
  const run = async (input: Record<string, unknown>) => {
    const session = store.createSession("");
    const job = store.enqueue("", session.id, input, "animate", undefined, "provider:cliproxyapi");
    const adapter = createCloudQueueAdapter({
      store,
      provider: remote.provider,
      resolve: cloud.resolve,
      saveMedia: async () => ({ url: "/fixture-video" }),
      saveGallery: async () => {},
    });
    await new GenerationQueue(store, adapter).tick();
    return store.job("", job.id)!;
  };
  try {
    const [profile] = await cloud.profiles();
    assert.equal(profile.defaults.resolution, "480p");
    assert.equal(profile.aspectPolicy, "reference");
    const accepted = await run(animate);
    assert.equal(accepted.providerJobId, "provider-video-7");
    const body = remote.calls.find((call) => call.path === "/v1/videos/generations")!.body!;
    assert.equal(body.model, "grok-imagine-video-1.5");
    assert.equal(body.aspect_ratio, undefined);
    assert.equal(body.duration, 8);
    assert.equal(body.resolution, "480p");
    const frame = String((body.image as { url: string }).url);
    assert.match(frame, /^data:image\/jpeg;base64,/);
    const sent = await sharp(Buffer.from(frame.split(",")[1], "base64")).metadata();
    assert.deepEqual([sent.format, sent.width, sent.height], ["jpeg", 600, 1000]);

    // Limits are refused before anything reaches the provider.
    const submissions = () =>
      remote.calls.filter((call) => call.path === "/v1/videos/generations").length;
    const override = await cloud.resolve({
      input: { ...animate, resolution: "1080p" },
      ownerId: "",
    });
    assert.equal(override.resolution, "1080p");
    assert.match((await run({ ...animate, duration: 20 })).reason, /between 1 and 15 seconds/);
    assert.match(
      (await run({ ...animate, resolution: "4k" })).reason,
      /supports 480p, 720p, 1080p resolution, not 4k/,
    );
    assert.equal(submissions(), 1);

    // A provider refusal fails the job with its status, which MCP reads to pause cloud video, and
    // the provider's own reason.
    remote.rejectVideos(true);
    const refused = await run(animate);
    assert.equal(refused.status, "failed");
    assert.match(refused.reason, /HTTP 429: Quota exhausted/);
    const failed = store.failedJobs("provider:cliproxyapi:", new Date(0).toISOString());
    assert.equal(failed.length, 3);
    assert.ok(failed.some((job) => job.id === refused.id));
    assert.deepEqual(
      store.failedJobs("provider:cliproxyapi:", new Date(Date.now() + 1000).toISOString()),
      [],
    );

    remote.rejectVideos(false);
    const ending = { ...animate, referenceAssets: [{ assetId: "photo", slot: "end" }] };
    const pinned = await cloud.resolve({ input: ending, ownerId: "" });
    assert.equal(pinned.resolution, "480p");
    assert.equal(
      (await cloud.resolve({ input: { ...ending, resolution: "720p" }, ownerId: "" })).resolution,
      "720p",
    );
    await remote.provider.video(pinned, new AbortController().signal);
    const pinnedBody = remote.calls.at(-1)!.body!;
    assert.equal(pinnedBody.aspect_ratio, "9:16");
    assert.match((pinnedBody.last_frame as { url: string }).url, /^data:image\/jpeg;base64,/);
    await assert.rejects(
      cloud.resolve({ input: { ...ending, resolution: "1080p" }, ownerId: "" }),
      /supports 480p, 720p resolution/,
    );
  } finally {
    store.close();
  }
});

/** A video provider whose status answers come from `answers`, one per poll, the last repeating. */
function videoProvider(answers: (() => Response)[], submits: (() => Response)[] = []) {
  const calls: { path: string; body?: Record<string, unknown> }[] = [];
  const fetchImpl: typeof fetch = async (request, init) => {
    const route = new URL(String(request)).pathname;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ path: route, body });
    if (route === "/v1/models") return Response.json({ data: [{ id: "grok-imagine-video-1.5" }] });
    if (route === "/v1/videos/generations") {
      const submitted = calls.filter((call) => call.path === route).length;
      return (
        submits[submitted - 1] || (() => Response.json({ request_id: `video-${submitted}` }))
      )();
    }
    if (route.startsWith("/v1/videos/")) {
      const polled = calls.filter((call) => call.path.startsWith("/v1/videos/video-")).length;
      return answers[Math.min(polled, answers.length) - 1]();
    }
    if (route === "/video.mp4") return new Response(new Uint8Array([1, 2]));
    throw new Error(`Unexpected fixture endpoint ${route}`);
  };
  return { calls, provider: new CliProxyMedia("https://proxy.test", "fixture-value", fetchImpl) };
}

function videoQueue(
  remote: ReturnType<typeof videoProvider>,
  clock: { now: number },
  soften?: (prompt: string, reason: string) => Promise<string>,
  rememberPrompt?: Parameters<typeof createCloudQueueAdapter>[0]["rememberPrompt"],
) {
  const store = new Store(openDatabase(":memory:"));
  const session = store.createSession("alice");
  const job = store.enqueue(
    "alice",
    session.id,
    { prompt: "A storm hits the pier" },
    "animate",
    undefined,
    "provider:cliproxyapi",
  );
  const adapter = createCloudQueueAdapter({
    store,
    provider: remote.provider,
    resolve: async (current) => ({
      ...input,
      kind: "video",
      model: "grok-imagine-video-1.5",
      prompt: String(current.input.prompt),
    }),
    rememberPrompt,
    ...(soften ? { soften: (_job, prompt, reason) => soften(prompt, reason) } : {}),
    saveMedia: async () => ({ url: "/fixture-video" }),
    saveGallery: async () => {},
    now: () => clock.now,
  });
  const queue = new GenerationQueue(store, adapter);
  return { store, queue, current: () => store.job("alice", job.id)! };
}

test("a refused video status poll fails the job with the provider's reason", async () => {
  const clock = { now: 0 };
  const remote = videoProvider([
    () => Response.json({ status: "pending" }),
    () => Response.json({ error: { message: "Request ID not found" } }, { status: 400 }),
  ]);
  const { store, queue, current } = videoQueue(remote, clock);
  try {
    await queue.tick();
    await queue.tick();
    assert.equal(current().status, "running");
    // The next poll waits for its backoff, not the next queue tick.
    await queue.tick();
    assert.equal(remote.calls.filter((call) => call.path === "/v1/videos/video-1").length, 1);
    clock.now += 2_000;
    await queue.tick();
    assert.equal(current().status, "failed");
    assert.match(current().reason, /no longer has this video.*HTTP 400: Request ID not found/);
  } finally {
    store.close();
  }
});

test("unanswered video polls back off and give up after half an hour", async () => {
  const clock = { now: 0 };
  const remote = videoProvider([() => new Response("upstream down", { status: 503 })]);
  const { store, queue, current } = videoQueue(remote, clock);
  try {
    await queue.tick();
    await queue.tick();
    assert.equal(current().status, "running");
    assert.match(current().reason, /HTTP 503: upstream down/);
    await queue.tick();
    assert.equal(remote.calls.filter((call) => call.path === "/v1/videos/video-1").length, 1);
    while (current().status === "running" && clock.now < 3_600_000) {
      clock.now += 120_000;
      await queue.tick();
    }
    assert.equal(current().status, "failed");
    assert.ok(clock.now >= 30 * 60_000 && clock.now < 35 * 60_000);
    assert.match(current().reason, /did not answer this video's status for 30 minutes/);
  } finally {
    store.close();
  }
});

test("a moderation refusal is retried once with a softened prompt, keeping both prompts", async () => {
  const clock = { now: 0 };
  const moderated = () =>
    Response.json({ error: { message: "Video rejected by content moderation" } }, { status: 400 });
  const remote = videoProvider([moderated]);
  const asked: string[] = [];
  const { store, queue, current } = videoQueue(remote, clock, async (prompt, reason) => {
    asked.push(reason);
    return `${prompt}, gently`;
  });
  try {
    await queue.tick();
    await queue.tick();
    assert.equal(asked.length, 1);
    assert.match(asked[0], /content moderation/);
    assert.equal(current().status, "running");
    assert.equal(current().providerJobId, "video-2");
    assert.equal(current().input.prompt, "A storm hits the pier, gently");
    assert.equal(current().input.refusedPrompt, "A storm hits the pier");
    const sent = remote.calls.filter((call) => call.path === "/v1/videos/generations");
    assert.equal(sent[1].body?.prompt, "A storm hits the pier, gently");
    // Refused again: no second rewrite, and the job says what was tried.
    await queue.tick();
    assert.equal(asked.length, 1);
    assert.equal(sent.length, 2);
    assert.equal(current().status, "failed");
    assert.match(current().reason, /refused this for moderation.*content moderation/);
    assert.match(current().reason, /retried once.*A storm hits the pier, gently/);
  } finally {
    store.close();
  }
});

test("a moderation refusal on submit is resubmitted once with the softened prompt", async () => {
  const clock = { now: 0 };
  const remote = videoProvider(
    [() => Response.json({ status: "done", video: { url: "https://media.test/video.mp4" } })],
    [() => Response.json({ error: "Prompt flagged by safety filter" }, { status: 400 })],
  );
  const remembered: { ownerId: string; prompt: unknown }[] = [];
  const { store, queue, current } = videoQueue(
    remote,
    clock,
    async () => "A pier at dusk",
    ({ ownerId, input }) => remembered.push({ ownerId, prompt: input.prompt }),
  );
  try {
    await queue.tick();
    assert.equal(current().providerJobId, "video-2");
    await queue.tick();
    assert.equal(current().status, "completed");
    assert.equal(current().input.refusedPrompt, "A storm hits the pier");
    assert.deepEqual(remembered, [{ ownerId: "alice", prompt: "A storm hits the pier" }]);
  } finally {
    store.close();
  }
});

test("a video submitted before moderation retries existed just fails when refused", async () => {
  const store = new Store(openDatabase(":memory:"));
  const remote = videoProvider([
    () =>
      Response.json(
        { error: { message: "Video rejected by content moderation" } },
        { status: 400 },
      ),
  ]);
  let softened = 0;
  try {
    const session = store.createSession("alice");
    const queued = store.enqueue(
      "alice",
      session.id,
      { prompt: "A storm hits the pier" },
      "animate",
      undefined,
      "provider:cliproxyapi",
    );
    // An earlier Studio's record: running, with no retry eligibility.
    store.save({ ...queued, status: "running", providerJobId: "video-1" });
    store.saveProviderRecord("alice", queued.id, {
      state: "running",
      request: { ...input, kind: "video", prompt: "A storm hits the pier" },
      providerId: "video-1",
      outputs: [],
    });
    const adapter = createCloudQueueAdapter({
      store,
      provider: remote.provider,
      resolve: async () => ({ ...input, kind: "video" }),
      soften: async () => {
        softened += 1;
        return "A pier at dusk";
      },
      saveMedia: async () => ({ url: "/fixture-video" }),
      saveGallery: async () => {},
    });
    await new GenerationQueue(store, adapter).tick();
    const job = store.job("alice", queued.id)!;
    assert.equal(job.status, "failed");
    assert.match(job.reason, /refused this for moderation.*HTTP 400: Video rejected/);
    assert.equal(softened, 0);
    assert.equal(remote.calls.filter((call) => call.path === "/v1/videos/generations").length, 0);
  } finally {
    store.close();
  }
});

/** A cloud queue whose refused jobs `fallBack` moves to a local worker that completes at once. */
function fallbackQueue(remote: ReturnType<typeof videoProvider>) {
  const store = new Store(openDatabase(":memory:"));
  const session = store.createSession("alice");
  const moved: string[] = [];
  let softened = 0;
  const cloud = createCloudQueueAdapter({
    store,
    provider: remote.provider,
    resolve: async (current) => ({
      ...input,
      kind: "video",
      model: "grok-imagine-video-1.5",
      prompt: String(current.input.prompt),
    }),
    soften: async () => {
      softened += 1;
      return "A pier at dusk";
    },
    saveMedia: async () => ({ url: "/fixture-video" }),
    saveGallery: async () => {},
  });
  const local: QueueAdapter = {
    submit: async () => ({ status: "completed", outputs: [{ url: "/local-video" }] }),
    observe: async () => undefined,
    cancel: async () => {},
    saveOutputs: async () => {},
  };
  const queue = new GenerationQueue(store, {
    ...routeAdapters((job) => (job.resource.startsWith("worker:") ? local : cloud)),
    fallBack: async (job) => {
      moved.push(job.id);
      return {
        input: {
          ...job.input,
          profileId: "local-video",
          fallbackFrom: {
            provider: "cliproxyapi",
            model: "grok",
            profileId: "",
            reason: job.reason,
          },
        },
        resource: "worker:local",
      };
    },
  });
  const enqueue = (extra = {}) =>
    store.enqueue(
      "alice",
      session.id,
      { prompt: "A storm hits the pier", ...extra },
      "animate",
      undefined,
      "provider:cliproxyapi",
    );
  return { store, queue, moved, softened: () => softened, enqueue };
}

test("a cloud quota refusal continues the same job on a local model, without softening", async () => {
  const remote = videoProvider(
    [() => Response.json({ status: "pending" })],
    [() => Response.json({ error: "Quota exhausted" }, { status: 429 })],
  );
  const { store, queue, moved, softened, enqueue } = fallbackQueue(remote);
  try {
    const { id } = enqueue();
    await queue.tick();
    const continued = store.job("alice", id)!;
    assert.deepEqual(moved, [id]);
    assert.equal(softened(), 0);
    assert.equal(continued.status, "queued");
    assert.equal(continued.resource, "worker:local");
    assert.equal(continued.backend, "local");
    assert.match(String((continued.input.fallbackFrom as { reason: string }).reason), /HTTP 429/);
    await queue.tick();
    assert.equal(store.job("alice", id)!.status, "completed");
  } finally {
    store.close();
  }
});

test("moderation falls back after its softened retry; other refusals and second fallbacks fail", async () => {
  const moderated = () =>
    Response.json({ error: { message: "Video rejected by content moderation" } }, { status: 400 });
  const remote = videoProvider(
    [moderated],
    [
      () => Response.json({ request_id: "video-1" }),
      () => Response.json({ request_id: "video-2" }),
      () => Response.json({ error: "Invalid size" }, { status: 400 }),
      () => Response.json({ error: "Quota exhausted" }, { status: 429 }),
    ],
  );
  const { store, queue, moved, softened, enqueue } = fallbackQueue(remote);
  try {
    // Moderation refuses the prompt and then its softened rewrite; only then does it move.
    const refused = enqueue();
    for (let tick = 0; tick < 3; tick++) await queue.tick();
    assert.equal(softened(), 1);
    assert.deepEqual(moved, [refused.id]);
    const continued = store.job("alice", refused.id)!;
    assert.equal(continued.resource, "worker:local");
    assert.equal(continued.input.refusedPrompt, "A storm hits the pier");
    // A refusal for anything else fails where it is.
    const invalid = enqueue();
    await queue.tick();
    assert.equal(store.job("alice", invalid.id)!.status, "failed");
    // A job that already fell back once never moves again.
    const again = enqueue({
      fallbackFrom: { provider: "cliproxyapi", model: "grok", profileId: "", reason: "quota" },
    });
    await queue.tick();
    assert.equal(store.job("alice", again.id)!.status, "failed");
    assert.deepEqual(moved, [refused.id]);
  } finally {
    store.close();
  }
});
