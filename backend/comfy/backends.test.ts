import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { startFakeComfy } from "../fixtures/fake-comfy.ts";
import { writeTestWorkflows } from "../fixtures/test-workflows.ts";
import type { ModelProfile } from "../model/models.ts";
import { reloadWorkers, workerById } from "../runtime/workers.ts";

const primaryFiles = new Map<string, Buffer>();
const videoFiles = new Map<string, Buffer>();
const primary = await startFakeComfy({ outputFiles: primaryFiles });
const video = await startFakeComfy({ outputFiles: videoFiles });
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-backends-"));
const imageWorker = { id: "primary", capabilities: ["image", "upscale", "models"] };
const videoWorker = { id: "video", capabilities: ["video"] };
const bothWorkers = JSON.stringify([
  { ...imageWorker, url: primary.url },
  { ...videoWorker, url: video.url },
]);
process.env.STUDIO_WORKERS = bothWorkers;
process.env.STUDIO_DATA_DIR = temporary;
writeTestWorkflows(temporary);
const { mergeWorkerModels, workerUrl } = await import("./backends.ts");
const { jobs, runJob } = await import("./jobs.ts");
const { comfy } = await import("./comfy.ts");
const store = await import("../gallery/store.ts");
const { setGallery, gallery: galleryRows } = await import("../fixtures/gallery.ts");
const { makePendingItems, outputsFrom } = await import("../gallery/records.ts");
const { comfyView } = await import("./media-routes.ts");
const { cancelPrompt } = await import("./queue.ts");
const { comfyOn } = await import("./comfy.ts");

test.after(async () => {
  await primary.close();
  await video.close();
  fs.rmSync(temporary, { recursive: true, force: true });
});

const waitFor = async (check: () => unknown) => {
  const until = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > until) throw new Error("Timed out waiting for fake ComfyUI");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

function request(backend: string): Parameters<typeof runJob>[1] {
  const common = {
    prompt: "a red ceramic teapot",
    negative: "",
    width: 512,
    height: 512,
    count: 1,
    steps: 4,
    cfg: 1,
    sampler: "euler",
    scheduler: "simple",
    seed: "1234",
    weightDtype: "default",
    comfyBackend: backend,
    createdAt: "2026-10-11T00:00:00Z",
  };
  if (backend === "video")
    return {
      ...common,
      kind: "video",
      family: "minimax_h3",
      workflow: "custom:test-video",
      profileId: "custom:test-video",
      model: "custom:test-video",
      frames: 124,
      fps: 24,
    };
  return {
    ...common,
    kind: "image",
    family: "sdxl",
    workflow: "custom:test-image",
    profileId: "custom:test-image",
    model: "custom:test-image",
  };
}

function queue(id: string, body: Parameters<typeof runJob>[1]) {
  const items = makePendingItems(id, body);
  setGallery([...items, ...galleryRows()]);
  jobs.set(id, {
    status: "queued",
    comfyBackend: body.comfyBackend,
    kind: body.kind,
    prompt: body.prompt,
    outputs: [],
    items,
  });
}

test(
  "concurrent image/video submissions, progress and completion stay on their own backends",
  { timeout: 10000 },
  async () => {
    // Written by the prompt assistant in chat: the record and what was typed ride in extra_data, so
    // a rebuild from history keeps them.
    const imageBody = {
      ...request("primary"),
      assistant: { preset: "cinematic", model: "cloud/text", source: "chat" },
      originalPrompt: "a cat",
    };
    const videoBody = request("video");
    queue("image-one", imageBody);
    queue("video-one", videoBody);
    const imageQueued = primary.nextPrompt();
    const videoQueued = video.nextPrompt();
    const imageRunning = runJob("image-one", imageBody);
    const videoRunning = runJob("video-one", videoBody);
    const [imagePrompt, videoPrompt] = await Promise.all([imageQueued, videoQueued]);
    assert.equal(imagePrompt.client_id, "image-one");
    assert.equal(videoPrompt.client_id, "video-one");
    // Node 20 follows history without a built-in WebSocket; newer runtimes also report live progress.
    if (typeof WebSocket === "function") {
      await Promise.all([primary.socketFor("image-one"), video.socketFor("video-one")]);
      assert.equal(primary.connected("video-one"), false);
      assert.equal(video.connected("image-one"), false);
      video.send("video-one", {
        type: "progress",
        data: { value: 2, max: 4, prompt_id: videoPrompt.id, node: "1" },
      });
      await waitFor(() => jobs.get("video-one")!.progress?.value === 2);
      assert.notEqual(jobs.get("image-one")!.progress?.value, 2);
    }
    primary.finish(imagePrompt.id, {
      outputs: { saved: { images: [{ filename: "image.png", type: "output" }] } },
    });
    video.finish(videoPrompt.id, {
      outputs: { saved: { videos: [{ filename: "video.mp4", type: "output" }] } },
    });
    await Promise.all([imageRunning, videoRunning]);
    assert.equal(jobs.get("image-one")!.status, "done");
    assert.equal(jobs.get("video-one")!.status, "done");
    assert.equal(
      (jobs.get("video-one")!.outputs![0].settings as { comfyBackend: string }).comfyBackend,
      "video",
    );
    assert.equal(jobs.get("image-one")!.outputs![0].type, "image");
    assert.equal(jobs.get("video-one")!.outputs![0].type, "video");
    const history = await comfy<Parameters<typeof store.recordsFromComfyHistory>[1]>(
      "video",
      "/history",
    );
    const recovered = store
      .recordsFromComfyHistory("video", history)
      .find((item) => item.jobId === "video-one");
    assert.ok(recovered);
    assert.equal(recovered.prompt, videoBody.prompt);
    assert.equal(recovered.width, 512);
    assert.equal(recovered.settings!.comfyBackend, "video");
    assert.equal(recovered.assistant, undefined);
    const primaryHistory = await comfy<Parameters<typeof store.recordsFromComfyHistory>[1]>(
      "primary",
      "/history",
    );
    const rebuilt = store
      .recordsFromComfyHistory("primary", primaryHistory)
      .find((item) => item.jobId === "image-one");
    assert.deepEqual(rebuilt?.assistant, {
      preset: "cinematic",
      model: "cloud/text",
      source: "chat",
    });
    assert.equal(rebuilt?.originalPrompt, "a cat");
    assert.equal(jobs.get("image-one")!.outputs![0].originalPrompt, "a cat");
    assert.deepEqual(makePendingItems("x", imageBody)[0].assistant, imageBody.assistant);
    assert.equal(makePendingItems("x", imageBody)[0].originalPrompt, "a cat");
  },
);

test("cancel a video without interrupting primary image work", async () => {
  const body = request("video");
  queue("video-cancel", body);
  const queued = video.nextPrompt();
  const running = runJob("video-cancel", body);
  const prompt = await queued;
  await waitFor(() => jobs.get("video-cancel")!.promptId);
  const before = primary.requests.length;
  await cancelPrompt(prompt.id, comfyOn(jobs.get("video-cancel")!.comfyBackend));
  jobs.set("video-cancel", { ...jobs.get("video-cancel"), status: "cancelling" });
  video.drop(prompt.id);
  await running;
  assert.equal(jobs.get("video-cancel")!.status, "cancelled");
  assert.equal(
    primary.requests.slice(before).some((item) => item.pathname === "/interrupt"),
    false,
  );
  assert.equal(
    video.requests.some((item) => item.pathname === "/interrupt"),
    true,
  );
});

test("video failure stays a video failure and is never retried on primary", async () => {
  const body = request("video");
  queue("video-error", body);
  const queued = video.nextPrompt();
  const running = runJob("video-error", body);
  const prompt = await queued;
  const before = primary.prompts.length;
  video.finish(prompt.id, { error: { exception_message: "test GPU error" } });
  await running;
  assert.equal(jobs.get("video-error")!.status, "failed");
  assert.equal(primary.prompts.length, before);
});

type Catalogue = Parameters<typeof mergeWorkerModels>[0][number]["models"];
const mergeBackendModels = (primaryModels: Catalogue, videoModels: Catalogue) =>
  mergeWorkerModels([
    { worker: workerById(imageWorker.id)!, models: primaryModels },
    { worker: workerById(videoWorker.id)!, models: videoModels },
  ]);

test("catalogue selects local video models from secondary", () => {
  const image = { id: "image", kind: "image", family: "sdxl" } as ModelProfile;
  const h3 = { id: "h3", kind: "video", family: "minimax_h3" } as ModelProfile;
  const recipe = {
    id: "custom:video-workflow",
    kind: "video",
    family: "minimax-h3",
  } as ModelProfile;
  assert.deepEqual(mergeBackendModels({ profiles: [recipe] }, { profiles: [recipe] }).profiles, [
    recipe,
  ]);
  assert.deepEqual(mergeBackendModels({ profiles: [recipe] }, { profiles: [] }).profiles, []);
  for (const family of ["wan21", "hunyuan15", "custom"]) {
    const localVideo = { id: `video:${family}`, kind: "video", family } as ModelProfile;
    assert.deepEqual(mergeBackendModels({ profiles: [localVideo] }, { profiles: [] }).profiles, []);
    assert.deepEqual(mergeBackendModels({ profiles: [] }, { profiles: [localVideo] }).profiles, [
      localVideo,
    ]);
  }
  const other = { id: "secondary-image", kind: "image", family: "sdxl" } as ModelProfile;
  assert.deepEqual(
    mergeBackendModels({ profiles: [image, h3] }, { profiles: [h3, other] }).profiles,
    [image, h3],
  );
  assert.deepEqual(mergeBackendModels({ profiles: [image, h3] }, { profiles: [] }).profiles, [
    image,
  ]);
  assert.equal(
    mergeBackendModels({ profiles: [image], defaults: { videoModel: "h3" } }, { profiles: [h3] })
      .defaults.videoModel,
    "h3",
  );
});

test("lost secondary configuration never silently falls back to primary", () => {
  process.env.STUDIO_WORKERS = JSON.stringify([{ ...imageWorker, url: primary.url }]);
  reloadWorkers();
  assert.throws(() => workerUrl("video"), /no longer configured/);
  assert.throws(() => workerUrl(""), { noWorker: true });
  process.env.STUDIO_WORKERS = bothWorkers;
  reloadWorkers();
  assert.equal(workerUrl("video"), video.url);
});

test("a ComfyUI file is read from the worker its address names", async () => {
  primaryFiles.set("same.png", Buffer.from("primary"));
  videoFiles.set("same.png", Buffer.from("video"));
  const [output] = outputsFrom("video", {
    outputs: { 9: { images: [{ filename: "same.png", type: "output" }] } },
  });
  const query = Object.fromEntries(new URLSearchParams(output.url.split("?")[1]));
  assert.equal(query.worker, "video");
  const videoFile = await comfyView(undefined, query);
  assert.ok("content" in videoFile);
  assert.equal(String(videoFile.content), "video");
  const primaryFile = await comfyView(undefined, { ...query, worker: "primary" });
  assert.ok("content" in primaryFile);
  assert.equal(String(primaryFile.content), "primary");
  assert.equal((await comfyView(undefined, { ...query, worker: "" })).status, 502);
});
